#!/usr/bin/env node
'use strict';
/**
 * Standalone Velora rendezvous server.
 *   node server/index.js [--port 21118] [--host 0.0.0.0] [--no-discovery]
 * Deploy this on a machine reachable by all your devices (LAN or public host),
 * then point every Velora client at ws://<host>:<port> (or wss:// behind a TLS proxy).
 */
const { createRendezvousServer } = require('./lib/rendezvous-server');
const P = require('../src/shared/protocol');

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};

const server = createRendezvousServer({
  port: Number(arg('port', process.env.VELORA_PORT || P.DEFAULT_PORT)),
  host: arg('host', '0.0.0.0'),
  discovery: !args.includes('--no-discovery'),
  logger: (m) => console.log(new Date().toISOString(), m),
});

server.ready.then((port) => console.log(`Velora rendezvous server listening on :${port}`))
  .catch((e) => { console.error('Failed to start:', e.message); process.exit(1); });

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close().then(() => process.exit(0)));
