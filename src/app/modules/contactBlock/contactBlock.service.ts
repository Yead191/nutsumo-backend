import { Types } from 'mongoose';
import { ContactBlockDetails } from '../../../errors/ContactInfoError';
import { errorLogger } from '../../../shared/logger';
import { User } from '../user/user.model';
import { ContactBlock } from './contactBlock.model';

const USER_FIELDS = 'name email role image phone status';

/** Saves a refused attempt. Never throws: logging must not break the response. */
const record = async (details: ContactBlockDetails & { user?: string; path?: string }) => {
  try {
    await ContactBlock.create({
      ...details,
      user: details.user && Types.ObjectId.isValid(details.user) ? details.user : undefined,
      path: details.path?.split('?')[0],
    });
  } catch (error) {
    errorLogger.error('Could not record contact block', error);
  }
};

const list = async (query: Record<string, unknown>) => {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const filter: Record<string, unknown> = {};
  if (query.source === 'photo' || query.source === 'text') filter.source = query.source;
  if (typeof query.user === 'string' && Types.ObjectId.isValid(query.user)) filter.user = query.user;

  const [items, total] = await Promise.all([
    ContactBlock.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate({ path: 'user', select: USER_FIELDS, model: User })
      .lean(),
    ContactBlock.countDocuments(filter),
  ]);
  return { items, pagination: { page, limit, total, totalPage: Math.ceil(total / limit) } };
};

/** Totals plus the people with the most attempts in the last 30 days. */
const summary = async () => {
  const since7 = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const since30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const [total, last7Days, photos, repeat] = await Promise.all([
    ContactBlock.countDocuments(),
    ContactBlock.countDocuments({ createdAt: { $gte: since7 } }),
    ContactBlock.countDocuments({ source: 'photo' }),
    ContactBlock.aggregate([
      { $match: { createdAt: { $gte: since30 }, user: { $ne: null } } },
      { $group: { _id: '$user', attempts: { $sum: 1 }, lastAt: { $max: '$createdAt' } } },
      { $sort: { attempts: -1, lastAt: -1 } },
      { $limit: 5 },
      { $lookup: { from: User.collection.name, localField: '_id', foreignField: '_id', as: 'user' } },
      { $unwind: '$user' },
      { $project: { _id: 0, attempts: 1, lastAt: 1, 'user._id': 1, 'user.name': 1, 'user.email': 1, 'user.role': 1, 'user.image': 1 } },
    ]),
  ]);
  return { total, last7Days, photos, text: total - photos, repeatOffenders: repeat };
};

export const ContactBlockServices = { record, list, summary };
