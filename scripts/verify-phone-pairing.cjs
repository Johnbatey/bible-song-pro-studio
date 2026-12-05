/* =========================================================================
   verify-phone-pairing — the address in the barcode, and the barcode itself
   -------------------------------------------------------------------------
   The phone pairing is one string: http(s)://<LAN address>:<port>/remote.html
   ?token=<36 hex chars>. Two things can make it fail on someone else's laptop
   while looking perfect on ours.

   The address: `os.networkInterfaces()` lists whatever the OS feels like
   first, so a VPN, Docker, WSL or a VirtualBox host-only adapter used to win
   and the barcode named an address the phone could never reach. lan-address.cjs
   ranks them instead; the tables below are the machines that actually get this
   wrong.

   The barcode: it is drawn from that string at 132 px, so the string has to
   stay short enough that each module is still a couple of pixels wide. These
   checks generate the longest URL the app can emit and assert the grid is
   small enough to scan, rather than assuming a number is fine.

   Pure node — no window, no Electron, no network.
   ========================================================================= */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const qrcode = require('qrcode-generator');

const root = process.cwd();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const { lanAddress, lanAddresses, rankAddresses } = require(path.join(root, 'src/electron/lan-address.cjs'));

let passed = 0;
const failures = [];

function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { passed += 1; console.log(`  ✓ ${name}`); return; }
  failures.push(`${name}\n      expected ${e}\n      actual   ${a}`);
  console.log(`  ✗ ${name}`);
}

function checkThat(name, condition, detail) {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); return; }
  failures.push(`${name}${detail ? `\n      ${detail}` : ''}`);
  console.log(`  ✗ ${name}`);
}

const v4 = (address, extra = {}) => ({ address, family: 'IPv4', internal: false, ...extra });
const internal = (address) => ({ address, family: 'IPv4', internal: true });

/* ── 1. Which address a phone is handed ──────────────────────────────────── */

console.log('LAN address ranking');

/* The one that started this: a Mac on Wi-Fi with a VPN up, an AirDrop
   interface and Internet Sharing bridged. The Wi-Fi address is the answer. */
check(
  'a macOS laptop with a VPN picks Wi-Fi, not the tunnel',
  rankAddresses({
    lo0: [internal('127.0.0.1'), { address: '::1', family: 'IPv6', internal: true }],
    utun3: [v4('100.101.102.103')],
    awdl0: [{ address: 'fe80::c8e:2aff:fe4d:9d81', family: 'IPv6', internal: false }],
    bridge0: [v4('192.168.2.1')],
    en0: [v4('192.168.1.42')],
  })[0],
  '192.168.1.42',
);

/* Windows lines up WSL, VirtualBox and Tailscale ahead of the real adapter
   often enough that this is the common support report. */
check(
  'a Windows laptop picks Wi-Fi over WSL, VirtualBox and Tailscale',
  rankAddresses({
    'VirtualBox Host-Only Network': [v4('192.168.56.1')],
    'vEthernet (WSL)': [v4('172.28.64.1')],
    Tailscale: [v4('100.88.1.2')],
    'Local Area Connection* 10': [v4('169.254.17.4')],
    'Wi-Fi': [v4('10.0.0.24')],
  })[0],
  '10.0.0.24',
);

/* Docker's default bridge is 172.17/16 and is on every Linux dev machine. */
check(
  'Docker and a loopback-only adapter are not candidates',
  rankAddresses({
    lo: [internal('127.0.0.1')],
    docker0: [v4('172.17.0.1')],
    eth0: [v4('192.168.0.31')],
  })[0],
  '192.168.0.31',
);

/* A VirtualBox NAT address is private too — the range alone must not win. */
check(
  'a private address on a virtual adapter still loses to the real one',
  rankAddresses({
    vmnet8: [v4('192.168.150.1')],
    en0: [v4('192.168.1.7')],
  })[0],
  '192.168.1.7',
);

check(
  'link-local (169.254) and loopback are dropped outright',
  rankAddresses({
    lo0: [internal('127.0.0.1')],
    en0: [v4('169.254.10.10')],
    en1: [v4('192.168.4.9')],
  }),
  ['192.168.4.9'],
);

check(
  'IPv6 is never a candidate',
  rankAddresses({
    en0: [
      { address: 'fe80::1', family: 'IPv6', internal: false },
      { address: '2001:db8::5', family: 'IPv6', internal: false },
      v4('192.168.1.7'),
    ],
  }),
  ['192.168.1.7'],
);

check(
  'a numeric family (4) is read the same as "IPv4"',
  rankAddresses({ en0: [{ address: '192.168.1.8', family: 4, internal: false }] }),
  ['192.168.1.8'],
);

check(
  'a machine with no reachable address answers with nothing, not loopback',
  rankAddresses({
    lo0: [internal('127.0.0.1')],
    en0: [v4('169.254.3.3')],
  }),
  [],
);

check(
  'the same address on two adapters is one answer',
  rankAddresses({ en0: [v4('192.168.1.5')], en7: [v4('192.168.1.5')] }),
  ['192.168.1.5'],
);

/* Order matters as much as the winner: Settings offers the rest, best first. */
check(
  'the whole list comes back best first, ties in the OS order',
  rankAddresses({
    utun0: [v4('10.8.0.6')],
    en0: [v4('192.168.1.5')],
    en1: [v4('192.168.1.6')],
  }),
  ['192.168.1.5', '192.168.1.6', '10.8.0.6'],
);

check('lanAddress() is the head of that list', lanAddress({ en0: [v4('192.168.1.9')] }), '192.168.1.9');
check('lanAddress() is null when there is nothing to offer', lanAddress({ lo0: [internal('127.0.0.1')] }), null);

/* This machine, right now: whatever it is, the answer must be openable by a
   phone — a real IPv4 address, never loopback and never link-local. */
const actualHosts = lanAddresses();
checkThat(
  'this machine offers only real, phone-openable addresses',
  actualHosts.every((host) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) && !/^127\./.test(host) && !/^169\.254\./.test(host)),
  `got ${JSON.stringify(actualHosts)}`,
);
console.log(`      ${actualHosts.length ? `this machine: ${actualHosts.join(', ')}` : 'this machine: no LAN address (offline?)'}`);

/* ── 2. The barcode those addresses turn into ────────────────────────────── */

console.log('\nBarcode capacity');

const TOKEN = 'a1b2c3d4e5f6'.repeat(3); // 36 chars, the shape of the per-launch key
const longest = `https://255.255.255.255:8957/remote.html?token=${TOKEN}`;
const shortest = `http://10.0.0.2:8942/remote.html?token=${TOKEN}`;

checkThat('a real pairing link stays short', longest.length <= 100, `${longest.length} chars`);

function matrix(url, size = 132) {
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  const count = qr.getModuleCount();
  let dark = 0;
  for (let row = 0; row < count; row++) for (let col = 0; col < count; col++) if (qr.isDark(row, col)) dark += 1;
  return { count, dark, modulePx: size / (count + 4) }; // +4 = the 2-module quiet zone each side
}

const grid = matrix(longest);
checkThat('the longest link still fits a scannable grid', grid.count <= 45, `${grid.count}×${grid.count} modules`);
checkThat('each module is at least 2.5 px at the panel size', grid.modulePx >= 2.5, `${grid.modulePx.toFixed(2)} px per module`);
checkThat('the grid is not blank', grid.dark > grid.count * 2, `${grid.dark} dark modules`);
console.log(`      ${grid.count}×${grid.count} modules, ${grid.modulePx.toFixed(1)} px each at 132 px`);

checkThat('the http fallback link encodes too', matrix(shortest).count > 0, 'generation failed');

/* A URL that does not survive QR encoding is worse than none: the panel would
   draw a square that looks like a code. qrcode-generator only handles ASCII
   and low-byte text reliably, so the link is checked to be plain ASCII. */
checkThat('the link is plain ASCII, which is what the encoder takes', /^[\x20-\x7E]+$/.test(longest), 'non-ASCII in the URL');

/* ── 3. The wiring that keeps them in step ───────────────────────────────── */

console.log('\nWiring');

const main = read('src/electron/main.cjs');
const modal = read('src/renderer/components/SettingsModal.tsx');

checkThat('main ranks the addresses instead of taking the first interface',
  /require\('\.\/lan-address\.cjs'\)/.test(main) && /function phoneRemoteLinks\(\)[\s\S]*?lanAddresses\(\)/.test(main),
  'main.cjs must build the phone links from lan-address.cjs');

checkThat('the barcode link and the rest of the list come from the same ranking',
  /remoteUrls: hosts\.map\(/.test(main) && /secureRemoteUrl: secure && hosts\.length/.test(main),
  'phoneRemoteLinks must map every ranked host');

checkThat('no phone link is built without a reachable address',
  /remoteUrl: hosts\.length \? link\(hosts\[0\], false\) : null/.test(main),
  'remoteUrl must be null rather than loopback when there is no LAN address');

checkThat('Settings re-reads the output status when it opens, not only at launch',
  /getStatus\?\.\(\)/.test(modal) && /setInterval\(refreshOutputStatus/.test(modal),
  'SettingsModal must refresh display status on open and while visible');

checkThat('the code, the input and the QR all use the one link',
  /<RemoteQrCode url=\{phoneRemoteUrl\}/.test(modal) && /value=\{phoneRemoteUrl\}/.test(modal),
  'RemoteQrCode and the copyable input must take phoneRemoteUrl');

/* The team scans this while the console is in use, so the one panel is drawn
   wherever the desk already is, from the one link Settings hands out. */
const chat = read('src/renderer/components/CrewChatCard.tsx');
const crewDock = read('src/renderer/components/CrewPanel.tsx');
const pairing = read('src/renderer/components/CrewPairingCode.tsx');
const settingsPanel = read('src/renderer/components/SettingsModal.tsx');

checkThat('the chat card has a QR tab', /'qr' \| 'media' \| 'messages'/.test(chat),
  'CrewChatCard must have the QR tab');

checkThat('the pairing panel draws the one link Settings draws',
  /secureRemoteUrl \|\| outputStatus\.remoteUrl/.test(pairing) &&
    /<RemoteQrCode url=\{phoneRemoteUrl\}/.test(pairing) &&
    /value=\{phoneRemoteUrl\}/.test(pairing),
  'CrewPairingCode must derive phoneRemoteUrl and show it as a code and a link');

/* A phone on the laptop's second network cannot open a code pointing at the
   first one, so the panel lists the same fallbacks Settings does — and both
   surfaces draw it from this one component rather than their own copy. */
checkThat('the pairing panel lists the other networks under the code',
  /const otherRemoteUrls = \(outputStatus\.remoteUrls \|\| \[\]\)[\s\S]{0,120}filter\(\(url\) => url !== phoneRemoteUrl\)/.test(pairing) &&
    /\{otherRemoteUrls\.map\(\(url\) =>/.test(pairing) &&
    /copyUrl\(url\)/.test(pairing),
  'CrewPairingCode must show and copy the other ranked remote links');

/* The card's launcher is hidden while the Crew dock is open, so the dock has to
   render the panel too or the code is unreachable at exactly that moment. */
checkThat('the card and the Crew dock render the one pairing panel',
  /<CrewPairingCode/.test(chat) && /<CrewPairingCode/.test(crewDock),
  'CrewChatCard and CrewPanel must both render CrewPairingCode');

/* Settings hands out the same expiring invite, so it has to state the same two
   things about it — the window left, and who holds a key — rather than showing
   a code with no idea when it stops working. */
checkThat('Settings counts the code down and lists the paired phones',
  /import \{ CrewPairingDetails \}/.test(settingsPanel) && /<CrewPairingDetails \/>/.test(settingsPanel),
  'Settings → Output must render CrewPairingDetails beside its link');

/* A second copy of the link would drift from Settings the first time either
   one changes, so neither surface builds its own. */
checkThat('neither surface builds its own code or link',
  !/<RemoteQrCode/.test(chat) && !/<RemoteQrCode/.test(crewDock) &&
    !/phoneRemoteUrl/.test(chat) && !/phoneRemoteUrl/.test(crewDock),
  'the code and link must live in CrewPairingCode alone');

/* ── Result ──────────────────────────────────────────────────────────────── */

console.log('');
if (failures.length) {
  console.error(`${failures.length} check(s) failed:\n`);
  for (const failure of failures) console.error(`  - ${failure}\n`);
  process.exit(1);
}
console.log(`Phone pairing verified: ${passed} checks — the barcode names an address a phone can reach, and it still encodes at 132 px.`);
