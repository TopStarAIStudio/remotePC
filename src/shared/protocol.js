'use strict';
/** Wire protocol constants shared by app and server. */
module.exports = {
  PROTOCOL_VERSION: 1,
  DEFAULT_PORT: 21118,
  DISCOVERY_PORT: 21119,
  DISCOVERY_MAGIC: 'velora-rendezvous',
  MAX_MESSAGE_BYTES: 256 * 1024,
};
