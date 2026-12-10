/* ── The secure twin of the remote ─────────────────────────────────────────
 *
 * A phone's microphone does not exist on a page served over http. Safari and
 * Chrome only expose navigator.mediaDevices in a secure context, and a LAN
 * address is not one — only https, localhost and 127.0.0.1 are. That is why
 * the voice note button did nothing on an iPhone: the page it was tapped on
 * had no microphone to ask for.
 *
 * So the remote gets an https address next to its http one. No public
 * authority issues a certificate for 192.168.x.x, so the app makes its own:
 * a self-signed certificate naming this machine's current LAN addresses,
 * generated once with the system's openssl and kept in userData. A phone shows
 * the usual "not private" warning the first time and then treats the page as
 * secure, which is exactly what the microphone needs. A certificate whose
 * addresses no longer match (DHCP moved the machine) is regenerated rather
 * than kept, because a name that does not match is worse than no listener.
 *
 * The listener itself is a TCP proxy: TLS is terminated here and the decrypted
 * stream is handed to the same loopback HTTP server as before. The REST API,
 * the token check, the WebSocket and every route therefore behave identically
 * over both addresses, and there is still only one implementation of the
 * remote to keep working.
 * ────────────────────────────────────────────────────────────────────────── */

const fs = require('fs');
const path = require('path');
const net = require('net');
const tls = require('tls');
const { execFileSync } = require('child_process');

const KEY_FILE = 'remote-key.pem';
const CERT_FILE = 'remote-cert.pem';
const HOSTS_FILE = 'remote-hosts.json';
const CONFIG_FILE = 'remote-openssl.cnf';

const isIp = (value) => /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(value);

/**
 * A certificate for the addresses a phone will actually type.
 *
 * openssl is used with a configuration file rather than -addext: macOS ships
 * LibreSSL, which does not have -addext, and a certificate without a subject
 * alternative name is refused outright by Safari.
 */
function certificateFor({ dir, hosts }) {
  const wanted = Array.from(new Set(['localhost', '127.0.0.1', ...(hosts || [])].filter(Boolean))).sort();
  const keyPath = path.join(dir, KEY_FILE);
  const certPath = path.join(dir, CERT_FILE);
  const hostsPath = path.join(dir, HOSTS_FILE);

  /** The cached pair, but only if it was made for these addresses. */
  const cached = () => {
    try {
      const key = fs.readFileSync(keyPath, 'utf8');
      const cert = fs.readFileSync(certPath, 'utf8');
      const listed = JSON.parse(fs.readFileSync(hostsPath, 'utf8'));
      const same = Array.isArray(listed)
        && listed.length === wanted.length
        && listed.every((host, index) => host === wanted[index]);
      return key && cert && same ? { key, cert } : null;
    } catch {
      return null;
    }
  };

  const existing = cached();
  if (existing) return existing;

  const names = wanted.filter((host) => !isIp(host)).map((host, index) => `DNS.${index + 1} = ${host}`);
  const addresses = wanted.filter(isIp).map((ip, index) => `IP.${index + 1} = ${ip}`);
  const config = [
    '[req]',
    'distinguished_name = subject',
    'x509_extensions = extensions',
    'prompt = no',
    '[subject]',
    'CN = Bible Song Pro Studio',
    '[extensions]',
    'basicConstraints = critical,CA:FALSE',
    'keyUsage = critical,digitalSignature,keyEncipherment',
    'extendedKeyUsage = serverAuth',
    'subjectAltName = @addresses',
    '[addresses]',
    ...names,
    ...addresses,
    '',
  ].join('\n');

  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, CONFIG_FILE), config, 'utf8');
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-days', '3650', '-nodes',
      '-keyout', keyPath, '-out', certPath, '-config', path.join(dir, CONFIG_FILE),
    ], { stdio: 'ignore', timeout: 30000 });
    fs.writeFileSync(hostsPath, JSON.stringify(wanted), 'utf8');
    const key = fs.readFileSync(keyPath, 'utf8');
    const cert = fs.readFileSync(certPath, 'utf8');
    if (!key || !cert) return { error: 'The secure certificate came back empty' };
    return { key, cert };
  } catch (error) {
    /* No openssl on this machine, or it refused to run. The rest of the remote
       still works over http; only the phone's microphone needs this. */
    return {
      error: `The secure link for phone voice notes could not be made (${(error && error.message) || 'openssl unavailable'})`,
    };
  }
}

/**
 * The https listener, forwarding to the plain server on loopback.
 *
 * Headers are untouched, so the token check and the origin rules run exactly
 * as they do for a phone on http; nothing here decides who gets in.
 */
function createSecureProxy({ key, cert, targetPort }) {
  const server = tls.createServer({ key, cert }, (socket) => {
    const upstream = net.connect({ host: '127.0.0.1', port: targetPort });
    const close = () => {
      socket.destroy();
      upstream.destroy();
    };
    socket.on('error', close);
    upstream.on('error', close);
    socket.on('close', () => upstream.destroy());
    upstream.on('close', () => socket.destroy());
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  /* A phone refusing the certificate is a client choice, not a fault of ours;
     logging every one of them would fill the console during a service. */
  server.on('tlsClientError', () => {});
  return server;
}

module.exports = { certificateFor, createSecureProxy };
