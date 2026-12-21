/** Socket.IO event names shared with the frontend chat client. */
export const CHAT_EVENTS = {
  MESSAGE: 'chat:message',
  CONVERSATION_UPDATED: 'chat:conversation',
  READ: 'chat:read',
  TYPING: 'chat:typing',
} as const;

/** Every authenticated socket joins its own user room. */
export const userRoom = (userId: string) => `user:${userId}`;

/** Key for the Nutsumo team's unread count on SUPPORT conversations. */
export const TEAM_KEY = 'team';

/**
 * Stand-in "participant" for the Nutsumo team, added to SUPPORT conversations
 * in user-facing responses so existing chat screens show "Nutsumo Support".
 */
export const SUPPORT_PARTICIPANT = {
  _id: 'nutsumo-support',
  name: 'Nutsumo Support',
  image: '',
  role: 'SUPPORT',
} as const;
