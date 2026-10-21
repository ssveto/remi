// shared/transport/protocol.ts
//
// The client and server only understand each other when they are built from the
// same protocol revision. Assets are ETag-cached, so after a deploy an old
// bundle can keep running against a new server; without a handshake check that
// shows up as random `undefined` fields rather than a clear error.

/**
 * Bump whenever the socket contract changes shape in a way an older client (or
 * server) cannot handle. Both sides exchange this during the handshake.
 */
export const PROTOCOL_VERSION = 2;

/** Prefix used in the handshake rejection message so the client can recognise it. */
export const PROTOCOL_MISMATCH_PREFIX = "protocol-mismatch";
