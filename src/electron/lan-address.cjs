/* =========================================================================
   lan-address — which of this machine's addresses a phone should use
   -------------------------------------------------------------------------
   The remote's link and its barcode are built from a LAN address, and a phone
   can only open the one that belongs to the network it is on. Taking the first
   non-internal IPv4 out of `os.networkInterfaces()` got that wrong often
   enough to look broken: a laptop with a VPN (utun / Tailscale), Docker, WSL or
   a VirtualBox host-only adapter usually has four or five addresses, and the
   OS is under no obligation to list the Wi-Fi one first. The operator then
   scans a barcode for 172.17.0.1 and the phone sits there.

   So candidates are ranked instead of taken in order:

     - adapters that are plainly virtual are pushed to the bottom by name —
       utun, tun, tap, Tailscale, ZeroTier, Docker, veth, vmnet, vboxnet,
       vEthernet (WSL and Hyper-V), VMware, VirtualBox, awdl, bridge, AP-mode;
     - adapters that look physical (en0/en7, eth0, wlan0, Wi-Fi, Ethernet) are
       preferred by the same measure;
     - an RFC 1918 address beats a public one, because a phone is on a home or
       church LAN;
     - carrier-grade NAT (100.64/10, which is what Tailscale hands out) loses;
     - loopback and 169.254 link-local are not candidates at all — 127.0.0.1 is
       the phone itself once it is in a barcode, and APIPA reaches nobody.

   Ties keep the OS's own order, so a machine with nothing unusual behaves
   exactly as it did before. The list is returned whole, best first: the remote
   page uses the first, and Settings offers the rest for the network where the
   guess is wrong. When nothing is left, the answer is an empty list — main
   then reports no phone link rather than handing out a loopback address that
   cannot work.
   ========================================================================= */

const net = require('node:net');
const os = require('node:os');

const LOOPBACK = /^(127\.|0\.0\.0\.0$)/;
const LINK_LOCAL = /^169\.254\./;
const CGNAT = /^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\./;
const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/;

/* Matched against the adapter's name, so these are substrings on purpose:
   "vEthernet (WSL)" and "VMware Network Adapter VMnet8" both contain theirs. */
const VIRTUAL_ADAPTER = /(utun|tun\d|tap\d|ppp\d|ipsec|tailscale|zerotier|docker|veth|vmnet|vboxnet|vethernet|hyper-?v|wsl|virtualbox|vmware|loopback|vpn|awdl|llw|bridge\d|ham\d|anpi\d|gif\d|stf\d|pdp_ip\d|rmnet\d)/i;

/* A phone is on a LAN, so these are the names worth trusting first. */
const PHYSICAL_ADAPTER = /^(en\d+|eth\d+|wlan\d+|wi-?fi|ethernet)/i;

const scoreOf = ({ address, name }) => {
  let score = 0;
  if (VIRTUAL_ADAPTER.test(name)) score -= 1000;
  if (PHYSICAL_ADAPTER.test(name)) score += 200;
  if (PRIVATE.test(address)) score += 100;
  if (CGNAT.test(address)) score -= 500;
  return score;
};

/**
 * The reachable IPv4 addresses in `interfaces`, best first.
 *
 * Split out from `lanAddresses` so a table of adapters can be handed in and the
 * ranking checked without a second network card.
 *
 * @param {NodeJS.Dict<Array<object>>} interfaces  as from os.networkInterfaces()
 * @returns {string[]}
 */
function rankAddresses(interfaces) {
  const candidates = [];
  let order = 0;

  for (const name of Object.keys(interfaces || {})) {
    for (const entry of interfaces[name] || []) {
      order += 1;
      if (!entry || entry.internal) continue;
      /* IPv6 is not a candidate: a phone would have to be handed a link-local
         fe80:: address with a scope id in the URL, and nothing scans that. */
      if (entry.family !== 'IPv4' && entry.family !== 4) continue;
      const address = String(entry.address || '');
      if (!net.isIPv4(address)) continue;
      if (LOOPBACK.test(address) || LINK_LOCAL.test(address)) continue;
      candidates.push({ address, name: String(name || ''), order, score: scoreOf({ address, name: String(name || '') }) });
    }
  }

  candidates.sort((a, b) => (b.score - a.score) || (a.order - b.order));

  /* The same address on two adapters (a dock and its passthrough) is one
     answer; the higher-scoring entry already came first. */
  const addresses = [];
  for (const candidate of candidates) {
    if (!addresses.includes(candidate.address)) addresses.push(candidate.address);
  }
  return addresses;
}

/**
 * Every address a phone on this network could be pointed at, best first.
 * @returns {string[]}
 */
function lanAddresses(interfaces = os.networkInterfaces()) {
  return rankAddresses(interfaces);
}

/**
 * The address a phone should use, or null when this machine is not on a
 * network a phone can reach. Null rather than 127.0.0.1: in a barcode or a
 * link on a phone, loopback is the phone, so it can only ever look broken.
 * @returns {string | null}
 */
function lanAddress(interfaces = os.networkInterfaces()) {
  return lanAddresses(interfaces)[0] || null;
}

module.exports = { lanAddress, lanAddresses, rankAddresses };
