import { Server, Socket } from 'socket.io';
import { z } from 'zod';
import { userRoom } from '../chat/chat.constants';
import { ACTIVE_CALL_STATUSES, CALL_EVENTS, DISCONNECT_GRACE_MS } from './call.constants';
import { Call } from './call.model';
import { CallServices } from './call.service';

type Ack = (response: { ok: boolean; data?: unknown; message?: string; code?: string }) => void;

const objectId = z.string().regex(/^[a-f\d]{24}$/i);
const startSchema = z.object({
  calleeId: objectId,
  type: z.enum(['AUDIO', 'VIDEO']).default('AUDIO'),
  conversationId: objectId.optional(),
  bookingId: objectId.optional(),
});
const callIdSchema = z.object({ callId: objectId });
/** WebRTC payloads (offer/answer SDP, ICE candidates, media state). Kept opaque but bounded. */
const signalSchema = z.object({
  callId: objectId,
  data: z
    .object({ type: z.enum(['offer', 'answer', 'candidate', 'media', 'hangup-intent']) })
    .passthrough()
    .refine(d => JSON.stringify(d).length < 20_000, 'Signal too large'),
});

const toAck = (ack: unknown): Ack => (typeof ack === 'function' ? (ack as Ack) : () => undefined);

const fail = (reply: Ack, error: any) => {
  const message: string = error?.message || 'Call failed';
  reply({ ok: false, message: message === 'BUSY' ? 'This person is on another call.' : message, code: message === 'BUSY' ? 'BUSY' : undefined });
};

/**
 * In-app calling over WebRTC. The server never touches media: it stores the
 * call state (MongoDB, so every cluster worker sees it) and relays the WebRTC
 * offer/answer/ICE messages between the two parties' private rooms.
 *
 * Each socket remembers which calls it is part of (`socket.data.calls`), so
 * signalling is only relayed from the tab/device that started or answered
 * the call.
 */
export const registerCallHandlers = (io: Server, socket: Socket, userId: string | null) => {
  const calls: Map<string, string> = (socket.data.calls = new Map());

  /**
   * The other party of an active call this user is in. Cached per socket; a
   * socket that reconnected mid-call (network blip) looks it up once.
   */
  const otherParty = async (callId: string) => {
    const cached = calls.get(callId);
    if (cached || !userId) return cached;
    const call = await Call.findOne({
      _id: callId,
      status: { $in: ACTIVE_CALL_STATUSES },
      $or: [{ caller: userId }, { callee: userId }],
    })
      .select('caller callee status')
      .lean();
    // A ringing call is only joined by the callee when they accept.
    if (!call || (call.status === 'RINGING' && String(call.caller) !== userId)) return undefined;
    const other = String(call.caller) === userId ? String(call.callee) : String(call.caller);
    calls.set(callId, other);
    return other;
  };

  socket.on(CALL_EVENTS.START, async (payload: unknown, ack?: unknown) => {
    const reply = toAck(ack);
    if (!userId) return reply({ ok: false, message: 'Please log in to call.' });
    const parsed = startSchema.safeParse(payload);
    if (!parsed.success) return reply({ ok: false, message: 'Invalid call request' });
    try {
      const call = await CallServices.startCall(userId, parsed.data);
      if (call) calls.set(String(call._id), parsed.data.calleeId);
      reply({ ok: true, data: { call, ...CallServices.getIceServers(userId) } });
    } catch (error) {
      fail(reply, error);
    }
  });

  socket.on(CALL_EVENTS.ACCEPT, async (payload: unknown, ack?: unknown) => {
    const reply = toAck(ack);
    const parsed = callIdSchema.safeParse(payload);
    if (!userId || !parsed.success) return reply({ ok: false, message: 'Invalid call' });
    try {
      const call = await CallServices.acceptCall(userId, parsed.data.callId, socket.id);
      const callerId = String((call?.caller as any)?._id || call?.caller);
      calls.set(parsed.data.callId, callerId);
      reply({ ok: true, data: { call, ...CallServices.getIceServers(userId) } });
    } catch (error) {
      fail(reply, error);
    }
  });

  socket.on(CALL_EVENTS.DECLINE, async (payload: unknown, ack?: unknown) => {
    const reply = toAck(ack);
    const parsed = callIdSchema.safeParse(payload);
    if (!userId || !parsed.success) return reply({ ok: false });
    reply({ ok: await CallServices.declineCall(userId, parsed.data.callId).catch(() => false) });
  });

  socket.on(CALL_EVENTS.END, async (payload: unknown, ack?: unknown) => {
    const reply = toAck(ack);
    const parsed = callIdSchema.safeParse(payload);
    if (!userId || !parsed.success) return reply({ ok: false });
    calls.delete(parsed.data.callId);
    reply({ ok: await CallServices.endCall(userId, parsed.data.callId).catch(() => false) });
  });

  socket.on(CALL_EVENTS.HEARTBEAT, async (payload: unknown) => {
    const parsed = callIdSchema.safeParse(payload);
    if (!userId || !parsed.success) return;
    if (!(await otherParty(parsed.data.callId).catch(() => undefined))) return;
    await CallServices.heartbeat(userId, parsed.data.callId).catch(() => undefined);
  });

  socket.on(CALL_EVENTS.SIGNAL, async (payload: unknown) => {
    const parsed = signalSchema.safeParse(payload);
    if (!userId || !parsed.success) return;
    const otherId = await otherParty(parsed.data.callId).catch(() => undefined);
    if (!otherId) return; // not part of this call
    io.to(userRoom(otherId)).emit(CALL_EVENTS.SIGNAL, {
      callId: parsed.data.callId,
      from: userId,
      data: parsed.data.data,
    });
  });

  socket.on('disconnect', () => {
    if (!userId || calls.size === 0) return;
    // A page reload or network blip reconnects quickly; only end the call if
    // the user has no sockets at all after the grace period.
    setTimeout(async () => {
      try {
        const sockets = await io.in(userRoom(userId)).fetchSockets();
        if (sockets.length === 0) await CallServices.endCallsForOfflineUser(userId);
      } catch {
        // Adapter unavailable: the heartbeat expiry cleans up instead.
      }
    }, DISCONNECT_GRACE_MS).unref?.();
  });
};
