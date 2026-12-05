import { Types } from 'mongoose';
import { Notification } from './notification.model';
import QueryBuilder from '../../builder/QueryBuilder';
import { INotification } from './notification.interface';
import ApiError from '../../../errors/ApiError';
import { StatusCodes } from 'http-status-codes';
import { User } from '../user/user.model';
import { USER_ROLES } from '../../../enums/user';
import { JwtPayload } from 'jsonwebtoken';
import { kafkaProducer } from '../../../tools/kafka/kafka-producers/kafka.producer';
import { sendPushToUsers } from '../../../helpers/pushHelper';

/** Mirror an in-app notification to the user's phones. */
const pushNotification = (n: any) => {
  if (!n?.receiver || !n?.title) return;
  const isCall = n.type === 'CALL';
  void sendPushToUsers([n.receiver], {
    title: n.title,
    body: n.message || '',
    data: { type: n.type || 'GENERAL', path: n.path || null, refId: n.refId ? String(n.refId) : null, notificationId: String(n._id || '') },
    channelId: 'default',
    // A missed call replaces the "is calling" notification for the same call.
    ...(isCall && n.refId ? { tag: `call-${n.refId}` } : {}),
  });
};

const createNotification = async (data: INotification) => {
  await kafkaProducer.sendMessage('utils', {
    type: 'SEND_NOTIFICATION',
    data,
  });
};

const saveNotification = async (data: INotification) => {
  const io = global.socketServer;
  const result = await Notification.create(data);
  io?.emit(`getNotification::${data.receiver}`, result);
  pushNotification(result);
  return result;
};

const createBulkNotifications = async (
  notifications: Array<
    Partial<INotification> & {
      receiver: Types.ObjectId;
      title: string;
      refId: Types.ObjectId;
      path: string;
    }
  >,
) => {
  if (!notifications || notifications.length === 0) {
    return [];
  }

  // 1. Single database round-trip batch insert
  const result = await Notification.insertMany(notifications);

  // 2. Real-time broadcast to each connected recipient
  const io = global.socketServer;
  if (io) {
    for (const notif of result) {
      io.emit(`getNotification::${notif.receiver}`, notif);
    }
  }
  result.forEach(pushNotification);

  return result;
};

const sendNotificationToAdmins = async (payload: {
  title: string;
  message: string;
  refId: any;
  path: string;
}) => {
  const admins = await User.find({
    $or: [{ role: USER_ROLES.ADMIN }, { role: USER_ROLES.SUPER_ADMIN }],
  });
  const io = global.socketServer;
  await Promise.all(
    admins.map(async admin => {
      const notification = await Notification.create({
        receiver: admin._id,
        title: payload.title,
        message: payload.message,
        refId: payload.refId,
        path: payload.path,
        seen: false,
      });
      io?.emit(`getNotification::${admin._id}`, notification);
    }),
  );
};

const getAllNotifications = async (
  user: JwtPayload,
  query: Record<string, any>,
) => {
  const notificationsQuery = new QueryBuilder(
    Notification.find({ receiver: user.id })
      .populate('sender', 'name email image _id')
      .populate('receiver', '_id'),
    query,
  )
    .search(['title', 'message'])
    .filter()
    .sort()
    .paginate()
    .fields();

  const unreadCount = await Notification.countDocuments({
    receiver: user.id,
    seen: false,
  });

  const [notifications, pagination] = await Promise.all([
    notificationsQuery.modelQuery.lean(),
    notificationsQuery.getPaginationInfo(),
  ]);

  return {
    data: { unreadCount, data: notifications },
    pagination,
  };
};

const getSingleNotification = async (id: string) => {
  const isExist = await Notification.findById(id).populate('sender receiver');
  if (!isExist) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Notification not found');
  }
  return isExist;
};

const updateNotification = async (
  id: string,
  payload: Partial<INotification>,
) => {
  const isExist = await Notification.findById(id);
  if (!isExist) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Notification not found');
  }

  const result = await Notification.findOneAndUpdate(
    { _id: id },
    { $set: payload },
    { new: true },
  );
  return result;
};

const deleteNotification = async (id: string) => {
  const isExist = await Notification.findById(id);
  if (!isExist) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Notification not found');
  }
  const result = await Notification.deleteOne({ _id: id });
  return result;
};

const readSingleNotification = async (id: string) => {
  const isExist = await Notification.findById(id);
  if (!isExist) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Notification not found');
  }

  const result = await Notification.findOneAndUpdate(
    { _id: id },
    { $set: { seen: true } },
    { new: true },
  );
  return result;
};

const readAllNotifications = async (user: JwtPayload) => {
  const result = await Notification.updateMany(
    { receiver: user.id, seen: false },
    { $set: { seen: true } },
  );
  return result;
};

const clearAllNotifications = async (user: JwtPayload) => {
  const result = await Notification.deleteMany({ receiver: user.id });
  return result;
};

export const NotificationServices = {
  createNotification,
  createBulkNotifications,
  sendNotificationToAdmins,
  getAllNotifications,
  getSingleNotification,
  updateNotification,
  deleteNotification,
  readSingleNotification,
  readAllNotifications,
  clearAllNotifications,
  saveNotification,
};
