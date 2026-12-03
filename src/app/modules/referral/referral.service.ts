import { StatusCodes } from 'http-status-codes';
import { Types } from 'mongoose';
import config from '../../../config';
import ApiError from '../../../errors/ApiError';
import { USER_ROLES } from '../../../enums/user';
import { logger } from '../../../shared/logger';
import { User } from '../user/user.model';
import { NotificationServices } from '../notification/notification.service';
import {
  generateUniqueReferralCode,
  normalizeReferralCode,
} from './referral.utils';

const SIGNUP_PATH = '/signup';

const referralLink = (code: string) =>
  `${config.frontend_url}${SIGNUP_PATH}?ref=${encodeURIComponent(code)}`;

const paging = (query: Record<string, unknown>) => {
  const limit = Math.min(Math.max(Number(query.limit) || 10, 1), 100);
  const page = Math.max(Number(query.page) || 1, 1);
  return { limit, page, skip: (page - 1) * limit };
};

const escapeRegex = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const REFERRER_FILTER = {
  status: { $ne: 'blocked' },
  role: { $in: [USER_ROLES.USER, USER_ROLES.ARTISAN] },
};

/** Users created before referrals existed get their code on first use. */
const ensureReferralCode = async (userId: string): Promise<string> => {
  const user = await User.findById(userId).select('referralCode');
  if (!user) throw new ApiError(StatusCodes.NOT_FOUND, 'User not found');
  if (user.referralCode) return user.referralCode;

  for (let attempt = 0; attempt < 3; attempt++) {
    const code = await generateUniqueReferralCode();
    try {
      const updated = await User.findOneAndUpdate(
        {
          _id: userId,
          $or: [
            { referralCode: { $exists: false } },
            { referralCode: null },
            { referralCode: '' },
          ],
        },
        { $set: { referralCode: code } },
        { new: true },
      ).select('referralCode');
      if (updated?.referralCode) return updated.referralCode;
      // Another request set it first.
      const fresh = await User.findById(userId).select('referralCode');
      if (fresh?.referralCode) return fresh.referralCode;
    } catch (error: any) {
      if (error?.code !== 11000) throw error; // duplicate code: try again
    }
  }
  throw new ApiError(
    StatusCodes.INTERNAL_SERVER_ERROR,
    'Could not create a referral code',
  );
};

/**
 * Resolves a referral code given at signup to the referrer's id.
 * Unknown or self codes are ignored: a stale link must never block signup.
 */
const resolveReferrer = async (
  code: string | undefined | null,
  newUserEmail?: string,
): Promise<Types.ObjectId | null> => {
  const normalized = normalizeReferralCode(code);
  if (!normalized) return null;
  const referrer = await User.findOne({
    referralCode: normalized,
    ...REFERRER_FILTER,
  }).select('_id email');
  if (!referrer) return null;
  if (newUserEmail && referrer.email === newUserEmail.toLowerCase()) {
    return null;
  }
  return referrer._id as Types.ObjectId;
};

/** Tells the referrer someone joined through their link. Never throws. */
const notifyReferrer = async (
  referrerId: Types.ObjectId,
  newUser: { _id: unknown; name: string; role: string },
) => {
  try {
    const referrer = await User.findById(referrerId).select('role');
    if (!referrer) return;
    const base = referrer.role === USER_ROLES.ARTISAN ? '/pro' : '/account';
    const joinedAs =
      newUser.role === USER_ROLES.ARTISAN ? 'professional' : 'customer';
    await NotificationServices.createNotification({
      receiver: referrerId,
      title: 'New referral joined 🎉',
      message: `${newUser.name} joined Nutsumo as a ${joinedAs} using your referral link.`,
      refId: newUser._id as Types.ObjectId,
      path: `${base}/referrals`,
      seen: false,
      type: 'referral',
    } as any);
  } catch (error) {
    logger.error('Failed to notify referrer', error);
  }
};

const validateCode = async (code: string) => {
  const normalized = normalizeReferralCode(code);
  if (!normalized) return { valid: false };
  const referrer = await User.findOne({
    referralCode: normalized,
    ...REFERRER_FILTER,
  })
    .select('name image')
    .lean();
  if (!referrer) return { valid: false };
  return {
    valid: true,
    referralCode: normalized,
    referrer: { name: referrer.name, image: referrer.image },
  };
};

const getMyReferralSummary = async (userId: string) => {
  const code = await ensureReferralCode(userId);
  const me = new Types.ObjectId(userId);
  const [user, totalReferred, customers, professionals] = await Promise.all([
    User.findById(userId)
      .select('referredBy referredAt')
      .populate('referredBy', 'name image role')
      .lean(),
    User.countDocuments({ referredBy: me }),
    User.countDocuments({ referredBy: me, role: USER_ROLES.USER }),
    User.countDocuments({ referredBy: me, role: USER_ROLES.ARTISAN }),
  ]);

  return {
    referralCode: code,
    referralLink: referralLink(code),
    totalReferred,
    customersReferred: customers,
    professionalsReferred: professionals,
    referredBy: user?.referredBy || null,
    referredAt: user?.referredAt || null,
  };
};

/** People the user referred. No email/phone: the referrer only sees names. */
const getMyReferrals = async (
  userId: string,
  query: Record<string, unknown>,
) => {
  const { limit, page, skip } = paging(query);
  const filter: Record<string, unknown> = {
    referredBy: new Types.ObjectId(userId),
  };
  if (query.role === USER_ROLES.USER || query.role === USER_ROLES.ARTISAN) {
    filter.role = query.role;
  }

  const [items, total] = await Promise.all([
    User.find(filter)
      .select('name image role verified referredAt createdAt')
      .sort({ referredAt: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    User.countDocuments(filter),
  ]);

  return {
    referrals: items.map(u => ({
      _id: u._id,
      name: u.name,
      image: u.image,
      role: u.role,
      verified: u.verified,
      joinedAt: u.referredAt || (u as any).createdAt,
    })),
    pagination: { page, limit, total, totalPage: Math.ceil(total / limit) },
  };
};

/** Admin: every referred user with their referrer. */
const getAllReferralsAdmin = async (query: Record<string, unknown>) => {
  const { limit, page, skip } = paging(query);
  const filter: Record<string, unknown> = { referredBy: { $ne: null } };

  if (query.role === USER_ROLES.USER || query.role === USER_ROLES.ARTISAN) {
    filter.role = query.role;
  }
  if (query.referrer && Types.ObjectId.isValid(String(query.referrer))) {
    filter.referredBy = new Types.ObjectId(String(query.referrer));
  }
  const term = String(query.searchTerm || '').trim();
  if (term) {
    const rx = new RegExp(escapeRegex(term), 'i');
    const referrers = await User.find({
      $or: [{ name: rx }, { email: rx }, { referralCode: rx }],
    })
      .select('_id')
      .limit(200)
      .lean();
    filter.$or = [
      { name: rx },
      { email: rx },
      { referredBy: { $in: referrers.map(r => r._id) } },
    ];
  }

  const [items, total] = await Promise.all([
    User.find(filter)
      .select(
        'name email image role status verified referredBy referredAt createdAt',
      )
      .populate('referredBy', 'name email image role referralCode')
      .sort({ referredAt: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    User.countDocuments(filter),
  ]);

  return {
    referrals: items,
    pagination: { page, limit, total, totalPage: Math.ceil(total / limit) },
  };
};

const getReferralStatsAdmin = async () => {
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);

  const referred = { referredBy: { $ne: null } };
  const [totalReferrals, thisMonth, byRole, topReferrers, referrerIds] =
    await Promise.all([
      User.countDocuments(referred),
      User.countDocuments({ ...referred, referredAt: { $gte: monthStart } }),
      User.aggregate<{ _id: string; count: number }>([
        { $match: referred },
        { $group: { _id: '$role', count: { $sum: 1 } } },
      ]),
      User.aggregate([
        { $match: referred },
        { $group: { _id: '$referredBy', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 10 },
        {
          $lookup: {
            from: User.collection.name,
            localField: '_id',
            foreignField: '_id',
            as: 'user',
            pipeline: [
              {
                $project: {
                  name: 1,
                  email: 1,
                  image: 1,
                  role: 1,
                  referralCode: 1,
                },
              },
            ],
          },
        },
        { $unwind: '$user' },
        { $project: { _id: 0, user: 1, count: 1 } },
      ]),
      User.distinct('referredBy', referred),
    ]);

  const roleCount = (role: string) =>
    byRole.find(r => r._id === role)?.count || 0;

  return {
    totalReferrals,
    referralsThisMonth: thisMonth,
    customersReferred: roleCount(USER_ROLES.USER),
    professionalsReferred: roleCount(USER_ROLES.ARTISAN),
    activeReferrers: referrerIds.length,
    topReferrers,
  };
};

export const ReferralServices = {
  ensureReferralCode,
  resolveReferrer,
  notifyReferrer,
  validateCode,
  getMyReferralSummary,
  getMyReferrals,
  getAllReferralsAdmin,
  getReferralStatsAdmin,
};
