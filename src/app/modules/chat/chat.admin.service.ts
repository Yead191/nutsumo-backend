import { StatusCodes } from 'http-status-codes';
import { Types } from 'mongoose';
import ApiError from '../../../errors/ApiError';
import { USER_ROLES } from '../../../enums/user';
import { errorLogger } from '../../../shared/logger';
import { NotificationServices } from '../notification/notification.service';
import { User } from '../user/user.model';
import { Conversation, Message } from './chat.model';
import { CHAT_EVENTS, TEAM_KEY } from './chat.constants';
import { ChatServices } from './chat.service';

/**
 * Nutsumo team inbox: staff talk to any customer or professional through one
 * SUPPORT conversation per person. Any staff member with the "support"
 * permission can read and reply; the person sees "Nutsumo Support".
 */

const PERSON_FIELDS = 'name email image role phone status';
const SENDER_FIELDS = 'name image role';

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const teamUnread = (unread: unknown) =>
  Number((unread as Record<string, number> | undefined)?.[TEAM_KEY] || 0);

const findSupport = async (conversationId: string) => {
  if (!Types.ObjectId.isValid(conversationId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Invalid conversation ID');
  }
  const conversation = await Conversation.findOne({ _id: conversationId, kind: 'SUPPORT' });
  if (!conversation) throw new ApiError(StatusCodes.NOT_FOUND, 'Conversation not found');
  return conversation;
};

const shape = (c: Record<string, any>) => ({
  _id: c._id,
  user: c.supportUser,
  lastMessage: c.lastMessage,
  lastMessageAt: c.lastMessageAt,
  lastFromTeam: Boolean(c.lastSender && c.supportUser && String(c.lastSender) !== String(c.supportUser?._id ?? c.supportUser)),
  unreadCount: teamUnread(c.unread),
  createdAt: c.createdAt,
});

/** Support conversations, newest first. Search by the person's name, email or phone. */
const list = async (query: Record<string, unknown>) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(query.limit) || 20));
  const filter: Record<string, unknown> = { kind: 'SUPPORT' };

  const search = typeof query.search === 'string' ? query.search.trim() : '';
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    const people = await User.find({ $or: [{ name: rx }, { email: rx }, { phone: rx }] })
      .select('_id')
      .limit(200)
      .lean();
    filter.supportUser = { $in: people.map(p => p._id) };
  }
  if (query.unread === 'true') filter[`unread.${TEAM_KEY}`] = { $gt: 0 };

  const [items, total] = await Promise.all([
    Conversation.find(filter)
      .sort({ lastMessageAt: -1, updatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('supportUser', PERSON_FIELDS)
      .lean(),
    Conversation.countDocuments(filter),
  ]);
  return {
    items: items.map(shape),
    pagination: { page, limit, total, totalPage: Math.ceil(total / limit) },
  };
};

/** Opens (or creates) the support conversation with a customer or professional. */
const openForUser = async (userId: string) => {
  if (!Types.ObjectId.isValid(userId)) throw new ApiError(StatusCodes.BAD_REQUEST, 'Invalid user ID');
  const person = await User.findById(userId).select('role');
  if (!person) throw new ApiError(StatusCodes.NOT_FOUND, 'User not found');
  if (person.role !== USER_ROLES.USER && person.role !== USER_ROLES.ARTISAN) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'You can only message customers and professionals');
  }
  const conversation = await Conversation.findOneAndUpdate(
    { kind: 'SUPPORT', supportUser: person._id },
    { $setOnInsert: { kind: 'SUPPORT', supportUser: person._id, participants: [person._id], unread: {} } },
    { new: true, upsert: true },
  )
    .populate('supportUser', PERSON_FIELDS)
    .lean();
  return shape(conversation!);
};

const getOne = async (conversationId: string) => {
  const conversation = await findSupport(conversationId);
  await conversation.populate('supportUser', PERSON_FIELDS);
  return shape(conversation.toObject());
};

const getMessages = async (conversationId: string, query: Record<string, unknown>) => {
  await findSupport(conversationId);
  const limit = Math.min(Number(query.limit) || 40, 100);
  const filter: Record<string, unknown> = { conversation: conversationId };
  if (query.before) filter.createdAt = { $lt: new Date(String(query.before)) };

  const messages = await Message.find(filter)
    .sort({ createdAt: -1 })
    .limit(limit + 1)
    .populate('sender', SENDER_FIELDS)
    .lean();
  return { messages: messages.slice(0, limit).reverse(), hasMore: messages.length > limit };
};

const send = async (conversationId: string, staffId: string, text: string, images: string[]) => {
  const conversation = await findSupport(conversationId);
  const body = (text || '').trim();
  if (!body && images.length === 0) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Message cannot be empty');
  }
  const personId = String(conversation.supportUser);

  const message = await Message.create({
    conversation: conversation._id,
    sender: staffId,
    text: body,
    images,
    fromTeam: true,
    readBy: [staffId],
  });

  conversation.unread.set(personId, (conversation.unread.get(personId) || 0) + 1);
  conversation.unread.set(TEAM_KEY, 0);
  conversation.lastMessage = body || '📷 Photo';
  conversation.lastMessageAt = message.createdAt;
  conversation.lastSender = new Types.ObjectId(staffId);
  await conversation.save();

  const payload = message.toObject();
  ChatServices.emitToUsers([personId], CHAT_EVENTS.MESSAGE, payload);
  ChatServices.emitToUsers([personId], CHAT_EVENTS.CONVERSATION_UPDATED, {
    _id: conversation._id,
    lastMessage: conversation.lastMessage,
    lastMessageAt: conversation.lastMessageAt,
    lastSender: conversation.lastSender,
    unread: Object.fromEntries(conversation.unread),
  });

  // In-app notification and push, so they see it even with the app closed.
  try {
    await NotificationServices.saveNotification({
      receiver: new Types.ObjectId(personId),
      title: 'New message from Nutsumo Support',
      message: (body || 'Sent you a photo').slice(0, 240),
      refId: conversation._id as Types.ObjectId,
      path: `/chat/${conversation._id}`,
      type: 'SUPPORT_MESSAGE',
      seen: false,
    });
  } catch (error) {
    errorLogger.error('Support message notification failed', error);
  }

  return Message.findById(message._id).populate('sender', SENDER_FIELDS).lean();
};

const markRead = async (conversationId: string, staffId: string) => {
  const conversation = await findSupport(conversationId);
  await Message.updateMany(
    { conversation: conversation._id, fromTeam: { $ne: true }, readBy: { $ne: staffId } },
    { $addToSet: { readBy: staffId } },
  );
  conversation.unread.set(TEAM_KEY, 0);
  await conversation.save();
  // Let the person see their messages were read.
  ChatServices.emitToUsers([String(conversation.supportUser)], CHAT_EVENTS.READ, {
    conversationId,
    readerId: 'nutsumo-support',
    readAt: new Date(),
  });
  return { conversationId, unreadCount: 0 };
};

const unreadTotal = async () => {
  const rows = await Conversation.find({ kind: 'SUPPORT', [`unread.${TEAM_KEY}`]: { $gt: 0 } })
    .select('unread')
    .lean();
  return {
    total: rows.reduce((sum, c) => sum + teamUnread(c.unread), 0),
    conversations: rows.length,
  };
};

/** Customers and professionals to start a chat with (support staff may lack People access). */
const searchPeople = async (query: Record<string, unknown>) => {
  const search = typeof query.search === 'string' ? query.search.trim() : '';
  const filter: Record<string, unknown> = {
    role: { $in: [USER_ROLES.USER, USER_ROLES.ARTISAN] },
    isDeleted: { $ne: true },
  };
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: rx }, { email: rx }, { phone: rx }];
  }
  return User.find(filter)
    .select(PERSON_FIELDS)
    .sort({ createdAt: -1 })
    .limit(Math.min(50, Math.max(1, Number(query.limit) || 20)))
    .lean();
};

export const ChatAdminServices = { searchPeople, list, openForUser, getOne, getMessages, send, markRead, unreadTotal };
