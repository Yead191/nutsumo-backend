import { StatusCodes } from 'http-status-codes';
import { Types } from 'mongoose';
import ApiError from '../../../errors/ApiError';
import { USER_ROLES } from '../../../enums/user';
import { User } from '../user/user.model';
import { Job } from '../job/job.model';
import { ContactAccessService } from './chat.access';
import { Conversation, Message } from './chat.model';
import { CHAT_EVENTS, SUPPORT_PARTICIPANT, TEAM_KEY, userRoom } from './chat.constants';
import { maskContactInfo } from '../../../shared/contactPrivacy';

const PARTICIPANT_FIELDS = 'name image role';

/** Adds the "Nutsumo Support" stand-in so chat screens show who the user is talking to. */
const decorate = <T extends { kind?: string; participants?: unknown[] }>(c: T) =>
  c.kind === 'SUPPORT'
    ? { ...c, isSupport: true, participants: [...(c.participants || []), SUPPORT_PARTICIPANT] }
    : { ...c, isSupport: false };

const emitToUsers = (userIds: string[], event: string, payload: unknown) => {
  const io = global.socketServer;
  if (!io) return;
  for (const id of userIds) io.to(userRoom(id)).emit(event, payload);
};

const assertParticipant = async (conversationId: string, userId: string) => {
  const conversation = await Conversation.findById(conversationId);
  if (!conversation) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Conversation not found');
  }
  if (!conversation.participants.some(p => p.toString() === userId)) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      'You are not part of this conversation',
    );
  }
  return conversation;
};

/**
 * Chats are between a customer and a professional, and only once the customer
 * has paid for a booking between them (see chat.access).
 */
const assertCanStart = async (
  starter: { _id: Types.ObjectId; role: string },
  other: { _id: Types.ObjectId; role: string },
) => {
  const roles = [starter.role, other.role].sort().join(':');
  if (roles !== [USER_ROLES.ARTISAN, USER_ROLES.USER].sort().join(':')) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      'Chats are only available between customers and professionals',
    );
  }
  const access = await ContactAccessService.between(
    starter._id.toString(),
    other._id.toString(),
  );
  if (!access.canMessage) {
    throw new ApiError(StatusCodes.FORBIDDEN, access.reason || ContactAccessService.NOT_PAID_REASON);
  }
};

/** The other person in a direct conversation. */
const otherParticipant = (participants: unknown[], userId: string) =>
  participants
    .map(p => String((p as { _id?: unknown })?._id ?? p))
    .find(id => id !== userId);

const startConversation = async (
  userId: string,
  participantId: string,
  jobId?: string,
) => {
  if (userId === participantId) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'You cannot message yourself');
  }

  const [me, other] = await Promise.all([
    User.findById(userId).select('role status'),
    User.findById(participantId).select('role status'),
  ]);
  if (!me || !other) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'User not found');
  }
  if (other.status === 'blocked') {
    throw new ApiError(StatusCodes.FORBIDDEN, 'This user is unavailable');
  }

  // One conversation per pair; reuse it (and refresh its job context).
  let conversation = await Conversation.findOne({
    kind: { $ne: 'SUPPORT' },
    participants: { $all: [me._id, other._id], $size: 2 },
  });

  if (!conversation) {
    await assertCanStart(me, other);
    conversation = await Conversation.create({
      participants: [me._id, other._id],
      unread: {},
    });
  }

  if (jobId && Types.ObjectId.isValid(jobId)) {
    const job = await Job.findById(jobId).select('_id');
    if (job && conversation.job?.toString() !== jobId) {
      conversation.job = job._id;
      await conversation.save();
    }
  }

  const populated = await Conversation.findById(conversation._id)
    .populate('participants', PARTICIPANT_FIELDS)
    .populate('job', 'title status budget')
    .lean();
  return {
    ...populated!,
    access: await ContactAccessService.between(userId, participantId),
  };
};

const getMyConversations = async (userId: string) => {
  const conversations = await Conversation.find({ participants: userId })
    .sort({ lastMessageAt: -1, updatedAt: -1 })
    .populate('participants', PARTICIPANT_FIELDS)
    .populate('job', 'title status budget')
    .lean();

  const others = conversations
    .filter(c => c.kind !== 'SUPPORT')
    .map(c => otherParticipant(c.participants, userId))
    .filter((id): id is string => Boolean(id));
  const accessByOther = await ContactAccessService.forMany(userId, others);

  return conversations.map(c => {
    const other = c.kind === 'SUPPORT' ? undefined : otherParticipant(c.participants, userId);
    return {
      ...decorate(c),
      unreadCount: Number((c.unread as unknown as Record<string, number>)?.[userId] || 0),
      access:
        c.kind === 'SUPPORT'
          ? ContactAccessService.SUPPORT_ACCESS
          : (other && accessByOther.get(other)) || {
              canMessage: false,
              canCall: false,
              reason: ContactAccessService.NOT_PAID_REASON,
            },
    };
  });
};

/** The user's conversation with the Nutsumo team, created on first use. */
const openMySupport = async (userId: string) => {
  const me = await User.findById(userId).select('role');
  if (!me) throw new ApiError(StatusCodes.NOT_FOUND, 'User not found');
  const conversation = await Conversation.findOneAndUpdate(
    { kind: 'SUPPORT', supportUser: me._id },
    { $setOnInsert: { kind: 'SUPPORT', supportUser: me._id, participants: [me._id], unread: {} } },
    { new: true, upsert: true },
  )
    .populate('participants', PARTICIPANT_FIELDS)
    .lean();
  return {
    ...decorate(conversation!),
    unreadCount: Number((conversation!.unread as unknown as Record<string, number>)?.[userId] || 0),
    access: ContactAccessService.SUPPORT_ACCESS,
  };
};

const getMessages = async (
  conversationId: string,
  userId: string,
  query: Record<string, unknown>,
) => {
  await assertParticipant(conversationId, userId);

  const limit = Math.min(Number(query.limit) || 30, 100);
  const filter: Record<string, unknown> = { conversation: conversationId };
  // Cursor pagination: load messages older than `before` (ISO date).
  if (query.before) filter.createdAt = { $lt: new Date(String(query.before)) };

  const messages = await Message.find(filter)
    .sort({ createdAt: -1 })
    .limit(limit + 1)
    .lean();

  const hasMore = messages.length > limit;
  return {
    messages: messages.slice(0, limit).reverse(),
    hasMore,
  };
};

const sendMessage = async (
  conversationId: string,
  userId: string,
  text: string,
  images: string[],
) => {
  const conversation = await assertParticipant(conversationId, userId);
  const raw = (text || '').trim();
  if (!raw && images.length === 0) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Message cannot be empty');
  }

  const isSupport = conversation.kind === 'SUPPORT';
  if (!isSupport) {
    const other = otherParticipant(conversation.participants, userId);
    const access = other
      ? await ContactAccessService.between(userId, other)
      : { canMessage: false, reason: ContactAccessService.NOT_PAID_REASON };
    if (!access.canMessage) {
      throw new ApiError(StatusCodes.FORBIDDEN, access.reason || ContactAccessService.NOT_PAID_REASON);
    }
  }
  // Keep communication on Nutsumo: hide phone numbers, emails and messenger
  // links so neither side can take the job off the platform. Talking to the
  // Nutsumo team is the exception: people may need to share their details.
  const { text: body, masked } = isSupport ? { text: raw, masked: false } : maskContactInfo(raw);

  const message = await Message.create({
    conversation: conversation._id,
    sender: userId,
    text: body,
    images,
    contactMasked: masked,
    readBy: [userId],
  });

  const participantIds = conversation.participants.map(p => p.toString());
  for (const id of participantIds) {
    if (id !== userId) {
      conversation.unread.set(id, (conversation.unread.get(id) || 0) + 1);
    }
  }
  if (isSupport) {
    conversation.unread.set(TEAM_KEY, (conversation.unread.get(TEAM_KEY) || 0) + 1);
  }
  conversation.lastMessage = body || '📷 Photo';
  conversation.lastMessageAt = message.createdAt;
  conversation.lastSender = new Types.ObjectId(userId);
  await conversation.save();

  const payload = message.toObject();
  emitToUsers(participantIds, CHAT_EVENTS.MESSAGE, payload);
  emitToUsers(participantIds, CHAT_EVENTS.CONVERSATION_UPDATED, {
    _id: conversation._id,
    lastMessage: conversation.lastMessage,
    lastMessageAt: conversation.lastMessageAt,
    lastSender: conversation.lastSender,
    unread: Object.fromEntries(conversation.unread),
  });

  return payload;
};

const markAsRead = async (conversationId: string, userId: string) => {
  const conversation = await assertParticipant(conversationId, userId);

  await Message.updateMany(
    { conversation: conversation._id, readBy: { $ne: userId } },
    { $addToSet: { readBy: userId } },
  );
  conversation.unread.set(userId, 0);
  await conversation.save();

  const participantIds = conversation.participants.map(p => p.toString());
  emitToUsers(participantIds, CHAT_EVENTS.READ, {
    conversationId,
    readerId: userId,
    readAt: new Date(),
  });
  return { conversationId, unreadCount: 0 };
};

const getUnreadTotal = async (userId: string) => {
  const conversations = await Conversation.find({ participants: userId })
    .select('unread')
    .lean();
  const total = conversations.reduce(
    (sum, c) =>
      sum + Number((c.unread as unknown as Record<string, number>)?.[userId] || 0),
    0,
  );
  return { total };
};

export const ChatServices = {
  startConversation,
  getMyConversations,
  openMySupport,
  getMessages,
  sendMessage,
  markAsRead,
  getUnreadTotal,
  assertParticipant,
  emitToUsers,
  decorate,
};
