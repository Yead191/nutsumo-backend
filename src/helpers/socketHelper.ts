import colors from 'colors';
import { Secret } from 'jsonwebtoken';
import { Server, Socket } from 'socket.io';
import config from '../config';
import { logger } from '../shared/logger';
import { jwtHelper } from './jwtHelper';
import { Conversation } from '../app/modules/chat/chat.model';
import { CHAT_EVENTS, userRoom } from '../app/modules/chat/chat.constants';
import {
  TRACKING_EVENTS,
  TrackingServices,
} from '../app/modules/booking/booking.tracking';
import { trackingPointSchema } from '../app/modules/booking/booking.tracking.controller';
import { registerCallHandlers } from '../app/modules/call/call.socket';

/**
 * Reads the JWT from the handshake (auth.token or Authorization header).
 * Anonymous sockets are still allowed: public broadcasts (notifications,
 * community feeds) don't need a user. Authenticated sockets also join their
 * private `user:<id>` room, which chat events are delivered to.
 */
const identify = (socket: Socket): string | null => {
  const raw =
    (socket.handshake.auth?.token as string | undefined) ||
    socket.handshake.headers.authorization?.replace(/^Bearer\s+/i, '');
  if (!raw) return null;
  try {
    const payload = jwtHelper.verifyToken(raw, config.jwt.jwt_secret as Secret);
    return payload?.id ? String(payload.id) : null;
  } catch {
    return null;
  }
};

const socket = (io: Server) => {
  io.on('connection', socket => {
    const userId = identify(socket);
    socket.data.userId = userId;
    if (userId) socket.join(userRoom(userId));
    logger.info(
      colors.blue(`A user connected${userId ? ` (user ${userId})` : ''}`),
    );

    // Typing indicator: relayed only between participants of the conversation.
    socket.on(
      CHAT_EVENTS.TYPING,
      async (payload: { conversationId?: string; isTyping?: boolean }) => {
        if (!userId || !payload?.conversationId) return;
        try {
          const conversation = await Conversation.findOne({
            _id: payload.conversationId,
            participants: userId,
          })
            .select('participants')
            .lean();
          if (!conversation) return;
          for (const participant of conversation.participants) {
            const id = participant.toString();
            if (id === userId) continue;
            io.to(userRoom(id)).emit(CHAT_EVENTS.TYPING, {
              conversationId: payload.conversationId,
              userId,
              isTyping: Boolean(payload.isTyping),
            });
          }
        } catch {
          // Ignore malformed ids.
        }
      },
    );

    // Live location: the professional streams GPS points for a booking trip.
    // The service checks they are the booking's professional and the trip is
    // active; the result is pushed to both participants as tracking:update.
    socket.on(
      TRACKING_EVENTS.LOCATION,
      async (
        payload: { bookingId?: string } & Record<string, unknown>,
        ack?: (response: { ok: boolean; data?: unknown; message?: string }) => void,
      ) => {
        const reply = typeof ack === 'function' ? ack : () => undefined;
        if (!userId || !payload?.bookingId) {
          return reply({ ok: false, message: 'Not authorized' });
        }
        const point = trackingPointSchema.safeParse(payload);
        if (!point.success) {
          return reply({ ok: false, message: 'Invalid location' });
        }
        try {
          const data = await TrackingServices.updateLocation(
            String(payload.bookingId),
            userId,
            point.data,
          );
          reply({ ok: true, data });
        } catch (error: any) {
          reply({ ok: false, message: error?.message || 'Location update failed' });
        }
      },
    );

    // In-app calls (WebRTC signalling).
    registerCallHandlers(io, socket, userId);

    //disconnect
    socket.on('disconnect', () => {
      logger.info(colors.red('A user disconnect'));
    });
  });
};

export const socketHelper = { socket };
