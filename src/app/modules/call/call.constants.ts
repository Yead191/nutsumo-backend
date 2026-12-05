/** Socket.IO event names for in-app calls. Shared with the web and mobile clients. */
export const CALL_EVENTS = {
  // client -> server (all take an ack callback)
  START: 'call:start',
  ACCEPT: 'call:accept',
  DECLINE: 'call:decline',
  END: 'call:end',
  SIGNAL: 'call:signal',
  HEARTBEAT: 'call:heartbeat',
  // server -> client
  INCOMING: 'call:incoming',
  ACCEPTED: 'call:accepted',
  ENDED: 'call:ended',
  // SIGNAL is also relayed server -> client
} as const;

export const CALL_TYPES = ['AUDIO', 'VIDEO'] as const;
export type CallType = (typeof CALL_TYPES)[number];

export const CALL_STATUSES = [
  'RINGING',
  'ONGOING',
  'ENDED',
  'MISSED',
  'DECLINED',
  'CANCELLED',
  'FAILED',
] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];

export const ACTIVE_CALL_STATUSES: CallStatus[] = ['RINGING', 'ONGOING'];

/** How long a call rings before it counts as missed. */
export const RING_TIMEOUT_MS = 40_000;
/** Clients send a heartbeat while a call is active; older calls are treated as dead. */
export const HEARTBEAT_STALE_MS = 45_000;
/** After a user's last socket disconnects, wait this long before ending their call. */
export const DISCONNECT_GRACE_MS = 20_000;
