import crypto from 'crypto';
import { StatusCodes } from 'http-status-codes';
import { Types } from 'mongoose';
import config from '../../../config';
import ApiError from '../../../errors/ApiError';
import { logger } from '../../../shared/logger';
import { SUPPORT_PARTICIPANT, userRoom } from '../chat/chat.constants';
import { USER_ROLES } from '../../../enums/user';
import { Conversation } from '../chat/chat.model';
import { ContactAccessService } from '../chat/chat.access';
import { User } from '../user/user.model';
import { NotificationServices } from '../notification/notification.service';
import { sendPushToUsers } from '../../../helpers/pushHelper';
import {
  ACTIVE_CALL_STATUSES,
  CALL_EVENTS,
  CallStatus,
  CallType,
  HEARTBEAT_STALE_MS,
  RING_TIMEOUT_MS,
} from './call.constants';
import { Call, ICall } from './call.model';

const PARTY_FIELDS = 'name image role';

const isStaffRole = (role?: string) => role === USER_ROLES.ADMIN || role === USER_ROLES.SUPER_ADMIN;

/**
 * Staff call people on behalf of the Nutsumo team: the person sees
 * "Nutsumo Support", as in the support chat, never the staff member's name.
 */
const showAsSupport = <T extends Record<string, any> | null | undefined>(party: T): T =>
  party && isStaffRole(party.role)
    ? ({ ...party, name: SUPPORT_PARTICIPANT.name, image: SUPPORT_PARTICIPANT.image, role: SUPPORT_PARTICIPANT.role } as T)
    : party;

const emitTo = (userIds: Array<string | Types.ObjectId>, event: string, payload: unknown) => {
  const io = global.socketServer;
  if (!io) return;
  for (const id of userIds) io.to(userRoom(String(id))).emit(event, payload);
};

/** The call as clients see it: both parties with name, image and role. */
const toClient = async (callId: Types.ObjectId | string) => {
  const call = await Call.findById(callId)
    .populate('caller', PARTY_FIELDS)
    .populate('callee', PARTY_FIELDS)
    .populate({ path: 'booking', select: 'bookingNumber job', populate: { path: 'job', select: 'title' } })
    .lean();
  if (!call) return null;
  const booking = call.booking as any;
  return {
    _id: call._id,
    type: call.type,
    status: call.status,
    caller: showAsSupport(call.caller as any),
    callee: showAsSupport(call.callee as any),
    conversation: call.conversation,
    booking: booking ? { _id: booking._id, bookingNumber: booking.bookingNumber } : null,
    context: booking?.job?.title || null,
    answeredAt: call.answeredAt,
    createdAt: call.createdAt,
  };
};

/**
 * TURN/STUN servers for WebRTC. TURN uses the coturn "REST API" scheme:
 * a short-lived username `<expiry>:<userId>` and an HMAC-SHA1 password made
 * with TURN_SECRET, so no long-lived TURN password reaches the client.
 * Static TURN_USERNAME/TURN_CREDENTIAL (hosted providers) are also supported.
 */
const getIceServers = (userId: string) => {
  const servers: Array<{ urls: string[]; username?: string; credential?: string }> = [];
  const stun = config.turn.stunUrls;
  if (stun.length) servers.push({ urls: stun });

  if (config.turn.urls.length) {
    if (config.turn.secret) {
      const expiry = Math.floor(Date.now() / 1000) + config.turn.ttlSeconds;
      const username = `${expiry}:${userId}`;
      const credential = crypto
        .createHmac('sha1', config.turn.secret)
        .update(username)
        .digest('base64');
      servers.push({ urls: config.turn.urls, username, credential });
    } else if (config.turn.username && config.turn.credential) {
      servers.push({
        urls: config.turn.urls,
        username: config.turn.username,
        credential: config.turn.credential,
      });
    }
  }
  return { iceServers: servers, ttlSeconds: config.turn.ttlSeconds };
};

/**
 * Who may call whom: a customer and a professional with a paid booking that
 * is still running (see chat/chat.access). Phone numbers are never exchanged;
 * the call runs inside Nutsumo.
 *
 * Staff (admins with the "support" section) may call any customer or
 * professional, as the Nutsumo team. People can't call staff.
 */
const callAccess = async (a: string, b: string): Promise<{ allowed: boolean; reason?: string }> => {
  const [caller, callee] = await Promise.all([
    User.findById(a).select('role staffPermissions').lean(),
    User.findById(b).select('role').lean(),
  ]);
  if (!caller || !callee) return { allowed: false, reason: 'This person is not available' };
  if (isStaffRole(callee.role)) return { allowed: false, reason: 'You cannot call the Nutsumo team.' };
  if (isStaffRole(caller.role)) {
    const sections = (caller as any).staffPermissions as string[] | undefined;
    const allowed =
      caller.role === USER_ROLES.SUPER_ADMIN || !Array.isArray(sections) || sections.includes('support');
    return allowed ? { allowed } : { allowed, reason: 'You need the support section to call people.' };
  }

  const access = await ContactAccessService.between(a, b);
  return access.canCall ? { allowed: true } : { allowed: false, reason: access.reason };
};

const canCall = async (a: string, b: string) => (await callAccess(a, b)).allowed;

/** Ends calls that stopped sending heartbeats (crashed tab, lost server). */
const expireStaleCalls = async (userId: string) => {
  const stale = new Date(Date.now() - HEARTBEAT_STALE_MS);
  await Call.updateMany(
    {
      status: { $in: ACTIVE_CALL_STATUSES },
      $or: [{ caller: userId }, { callee: userId }],
      lastActiveAt: { $lt: stale },
    },
    { $set: { status: 'FAILED', endedAt: new Date(), endReason: 'STALE' } },
  );
};

const isBusy = async (userId: string) => {
  await expireStaleCalls(userId);
  return Boolean(
    await Call.exists({
      status: { $in: ACTIVE_CALL_STATUSES },
      $or: [{ caller: userId }, { callee: userId }],
    }),
  );
};

/** Opens the person's chat with the Nutsumo team (same path as support replies). */
const supportPath = (conversationId?: unknown) => (conversationId ? `/chat/${conversationId}` : messagesPath(undefined));

const messagesPath = (role: string | undefined, conversationId?: unknown) =>
  `${role === 'ARTISAN' ? '/pro/messages' : '/account/messages'}${conversationId ? `?c=${conversationId}` : ''}`;

const notifyMissed = async (call: ICall) => {
  try {
    const [caller, callee] = await Promise.all([
      User.findById(call.caller).select('name role').lean(),
      User.findById(call.callee).select('role').lean(),
    ]);
    const fromSupport = isStaffRole(caller?.role);
    await NotificationServices.createNotification({
      receiver: call.callee,
      sender: call.caller,
      title: 'Missed call',
      message: `${fromSupport ? SUPPORT_PARTICIPANT.name : caller?.name || 'Someone'} tried to ${call.type === 'VIDEO' ? 'video ' : ''}call you on Nutsumo.`,
      refId: call._id as Types.ObjectId,
      path: fromSupport ? supportPath(call.conversation) : messagesPath(callee?.role, call.conversation),
      seen: false,
      type: 'CALL',
    } as any);
  } catch (error) {
    logger.error(`Missed-call notification failed: ${String(error)}`);
  }
};

/** Moves a call to a final status once (race-safe across workers) and tells both parties. */
const finish = async (
  callId: string,
  from: CallStatus[],
  status: CallStatus,
  extra: { endedBy?: string; endReason?: string } = {},
) => {
  const now = new Date();
  const call = await Call.findOneAndUpdate(
    { _id: callId, status: { $in: from } },
    {
      $set: {
        status,
        endedAt: now,
        endReason: extra.endReason || status,
        ...(extra.endedBy ? { endedBy: new Types.ObjectId(extra.endedBy) } : {}),
      },
    },
    { new: true },
  );
  if (!call) return null;

  if (call.answeredAt) {
    call.duration = Math.max(0, Math.round((now.getTime() - call.answeredAt.getTime()) / 1000));
    await Call.updateOne({ _id: call._id }, { $set: { duration: call.duration } });
  }

  emitTo([call.caller, call.callee], CALL_EVENTS.ENDED, {
    callId: String(call._id),
    status: call.status,
    reason: call.endReason,
    duration: call.duration,
    endedBy: extra.endedBy || null,
  });

  if (status === 'MISSED' || status === 'CANCELLED') await notifyMissed(call);
  return call;
};

const startCall = async (
  callerId: string,
  payload: { calleeId: string; type: CallType; conversationId?: string; bookingId?: string },
) => {
  const { calleeId } = payload;
  if (!Types.ObjectId.isValid(calleeId) || calleeId === callerId) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Invalid person to call');
  }
  const callee = await User.findById(calleeId).select('status').lean();
  if (!callee || callee.status === 'blocked') {
    throw new ApiError(StatusCodes.NOT_FOUND, 'This person is not available');
  }
  const access = await callAccess(callerId, calleeId);
  if (!access.allowed) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      access.reason || ContactAccessService.ENDED_REASON,
    );
  }
  if (await isBusy(callerId)) {
    throw new ApiError(StatusCodes.CONFLICT, 'You are already on a call.');
  }
  if (await isBusy(calleeId)) {
    throw new ApiError(StatusCodes.CONFLICT, 'BUSY');
  }

  // A staff call belongs to the person's support chat; other calls to the pair's own chat.
  const callerRole = (await User.findById(callerId).select('role').lean())?.role;
  const conversation = isStaffRole(callerRole)
    ? (await Conversation.findOne({ kind: 'SUPPORT', supportUser: calleeId }).select('_id').lean())?._id || null
    : payload.conversationId && Types.ObjectId.isValid(payload.conversationId)
      ? payload.conversationId
      : (await Conversation.findOne({ participants: { $all: [callerId, calleeId] } })
          .sort({ lastMessageAt: -1 })
          .select('_id')
          .lean())?._id || null;

  const call = await Call.create({
    caller: callerId,
    callee: calleeId,
    type: payload.type === 'VIDEO' ? 'VIDEO' : 'AUDIO',
    conversation,
    booking:
      payload.bookingId && Types.ObjectId.isValid(payload.bookingId) ? payload.bookingId : null,
    lastActiveAt: new Date(),
  });

  const view = await toClient(call._id);
  emitTo([calleeId], CALL_EVENTS.INCOMING, view);

  // Ring the callee's phone even when the app is in the background or closed.
  // Tapping it (or "Answer") opens the app, which picks the call up from /call/active.
  const caller = (view as any)?.caller;
  void sendPushToUsers([calleeId], {
    title: `${caller?.name || 'Someone'} is calling`,
    body: `Incoming ${call.type === 'VIDEO' ? 'video' : 'voice'} call on Nutsumo`,
    data: { type: 'CALL_INCOMING', callId: String(call._id), callType: call.type },
    channelId: 'calls',
    categoryId: 'incoming_call',
    priority: 'high',
    ttl: Math.ceil(RING_TIMEOUT_MS / 1000),
    interruptionLevel: 'time-sensitive',
    tag: `call-${call._id}`,
  });

  // Ring timeout. Runs on this worker; finish() is a no-op if the call moved on.
  setTimeout(() => {
    void finish(String(call._id), ['RINGING'], 'MISSED', { endReason: 'NO_ANSWER' });
  }, RING_TIMEOUT_MS).unref?.();

  return view;
};

const acceptCall = async (userId: string, callId: string, socketId: string) => {
  const call = await Call.findOneAndUpdate(
    { _id: callId, callee: userId, status: 'RINGING' },
    { $set: { status: 'ONGOING', answeredAt: new Date(), lastActiveAt: new Date() } },
    { new: true },
  );
  if (!call) throw new ApiError(StatusCodes.GONE, 'This call is no longer ringing.');
  // The callee's other tabs/devices stop ringing; the caller starts the WebRTC offer.
  emitTo([call.caller, call.callee], CALL_EVENTS.ACCEPTED, { callId, socketId });
  return toClient(call._id);
};

const declineCall = async (userId: string, callId: string) => {
  // Only the person being called can decline.
  if (!(await Call.exists({ _id: callId, callee: userId, status: 'RINGING' }))) return false;
  return Boolean(
    await finish(callId, ['RINGING'], 'DECLINED', { endedBy: userId, endReason: 'DECLINED' }),
  );
};

/** Hang up. Before answer: the caller cancels (a missed call for the callee). */
const endCall = async (userId: string, callId: string) => {
  const call = await Call.findOne({
    _id: callId,
    $or: [{ caller: userId }, { callee: userId }],
  })
    .select('status caller')
    .lean();
  if (!call) return false;
  if (call.status === 'RINGING') {
    const isCaller = String(call.caller) === userId;
    return Boolean(
      await finish(callId, ['RINGING'], isCaller ? 'CANCELLED' : 'DECLINED', {
        endedBy: userId,
        endReason: isCaller ? 'CANCELLED' : 'DECLINED',
      }),
    );
  }
  return Boolean(await finish(callId, ['ONGOING'], 'ENDED', { endedBy: userId, endReason: 'HANGUP' }));
};

const heartbeat = async (userId: string, callId: string) => {
  await Call.updateOne(
    { _id: callId, status: { $in: ACTIVE_CALL_STATUSES }, $or: [{ caller: userId }, { callee: userId }] },
    { $set: { lastActiveAt: new Date() } },
  );
};

/** Called when a user has had no sockets for the grace period. */
const endCallsForOfflineUser = async (userId: string) => {
  const calls = await Call.find({
    status: { $in: ACTIVE_CALL_STATUSES },
    $or: [{ caller: userId }, { callee: userId }],
  })
    .select('_id status caller')
    .lean();
  for (const call of calls) {
    if (call.status === 'RINGING' && String(call.caller) !== userId) continue; // callee may come back online
    await finish(String(call._id), ['RINGING', 'ONGOING'], call.status === 'RINGING' ? 'CANCELLED' : 'ENDED', {
      endedBy: userId,
      endReason: 'DISCONNECTED',
    });
  }
};

const getHistory = async (userId: string, query: Record<string, unknown>) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(query.limit) || 20));
  const filter = { $or: [{ caller: userId }, { callee: userId }] };
  const [rows, total] = await Promise.all([
    Call.find(filter)
      .populate('caller', PARTY_FIELDS)
      .populate('callee', PARTY_FIELDS)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Call.countDocuments(filter),
  ]);
  return {
    calls: rows.map(c => ({
      ...c,
      caller: showAsSupport(c.caller as any),
      callee: showAsSupport(c.callee as any),
      direction: String((c.caller as any)?._id || c.caller) === userId ? 'OUTGOING' : 'INCOMING',
    })),
    pagination: { total, page, limit, totalPage: Math.ceil(total / limit) || 1 },
  };
};

/** The user's current call, if any (lets a reloaded tab or app restore the call UI). */
const getActiveCall = async (userId: string) => {
  await expireStaleCalls(userId);
  const call = await Call.findOne({
    status: { $in: ACTIVE_CALL_STATUSES },
    $or: [{ caller: userId }, { callee: userId }],
  })
    .select('_id')
    .lean();
  return call ? toClient(call._id) : null;
};

export const CallServices = {
  getIceServers,
  canCall,
  callAccess,
  startCall,
  acceptCall,
  declineCall,
  endCall,
  heartbeat,
  endCallsForOfflineUser,
  getHistory,
  getActiveCall,
};
