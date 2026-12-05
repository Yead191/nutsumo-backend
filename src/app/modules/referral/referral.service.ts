import { StatusCodes } from 'http-status-codes';
import { Types } from 'mongoose';
import config from '../../../config';
import ApiError from '../../../errors/ApiError';
import { USER_ROLES } from '../../../enums/user';
import { logger } from '../../../shared/logger';
import { User } from '../user/user.model';
import { NotificationServices } from '../notification/notification.service';
import { SettingsServices } from '../settings/settings.service';
import { generateUniqueReferralCode, normalizeReferralCode } from './referral.utils';
import {
  INVITE_CHANNELS,
  InviteChannel,
  REFERRAL_STATUSES,
  Referral,
  ReferralEarning,
  ReferralFlag,
  ReferralInvite,
} from './referral.model';
import { ReferralRewardServices } from './referralReward.service';

const SIGNUP_PATH = '/signup';

const referralLink = (code: string) => `${config.frontend_url}${SIGNUP_PATH}?ref=${encodeURIComponent(code)}`;

const paging = (query: Record<string, unknown>) => {
  const limit = Math.min(Math.max(Number(query.limit) || 10, 1), 100);
  const page = Math.max(Number(query.page) || 1, 1);
  return { limit, page, skip: (page - 1) * limit };
};

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const digits = (phone?: string | null) => (phone || '').replace(/\D/g, '').slice(-9);
const roleOf = (role?: string) => (role === USER_ROLES.ARTISAN ? 'ARTISAN' : 'USER');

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
          $or: [{ referralCode: { $exists: false } }, { referralCode: null }, { referralCode: '' }],
        },
        { $set: { referralCode: code } },
        { new: true },
      ).select('referralCode');
      if (updated?.referralCode) return updated.referralCode;
      const fresh = await User.findById(userId).select('referralCode');
      if (fresh?.referralCode) return fresh.referralCode;
    } catch (error: any) {
      if (error?.code !== 11000) throw error; // duplicate code: try again
    }
  }
  throw new ApiError(StatusCodes.INTERNAL_SERVER_ERROR, 'Could not create a referral code');
};

/**
 * Resolves a referral code given at signup to the referrer's id. Unknown codes
 * and self-referrals (same email or phone) are ignored: a stale link must never
 * block signup.
 */
const resolveReferrer = async (
  code: string | undefined | null,
  newUser: { email?: string; phone?: string } = {},
): Promise<Types.ObjectId | null> => {
  const normalized = normalizeReferralCode(code);
  if (!normalized) return null;
  const referrer = await User.findOne({ referralCode: normalized, ...REFERRER_FILTER }).select('_id email phone');
  if (!referrer) return null;
  if (newUser.email && referrer.email === newUser.email.toLowerCase()) return null;
  if (digits(newUser.phone) && digits(newUser.phone) === digits(referrer.phone)) return null;
  return referrer._id as Types.ObjectId;
};

/** Remembers the phone / browser an account uses (duplicate-account checks). Never throws. */
const recordDevice = async (who: { userId?: string; email?: string; deviceId?: string }) => {
  if (!who.deviceId) return;
  try {
    const filter = who.userId ? { _id: who.userId } : { email: (who.email || '').toLowerCase() };
    await User.updateOne(filter, { $addToSet: { deviceIds: who.deviceId } });
  } catch (error: any) {
    logger.warn(`[Referral] Could not record device: ${error?.message || error}`);
  }
};

/**
 * Called right after someone signs up through a link: opens their referral
 * row with any fraud signals, and tells the referrer. Never throws.
 */
const onReferredSignup = async (
  referrerId: Types.ObjectId,
  newUser: { _id: unknown; name: string; role: string; phone?: string },
  meta: { deviceId?: string; ip?: string } = {},
) => {
  try {
    const referrer = await User.findById(referrerId).select('role phone +deviceIds +signupIp').lean();
    if (!referrer) return;
    const newId = new Types.ObjectId(String(newUser._id));

    const flags: ReferralFlag[] = [];
    if (meta.deviceId && (referrer as any).deviceIds?.includes(meta.deviceId)) flags.push('SAME_DEVICE_AS_REFERRER');
    if (meta.ip && (referrer as any).signupIp && meta.ip === (referrer as any).signupIp) flags.push('SAME_IP_AS_REFERRER');
    if (digits(newUser.phone) && digits(newUser.phone) === digits(referrer.phone)) flags.push('SAME_PHONE_AS_REFERRER');
    if (meta.deviceId) {
      const others = await User.countDocuments({
        deviceIds: meta.deviceId,
        _id: { $nin: [newId, referrerId] },
      });
      if (others > 0) flags.push('DEVICE_SHARED_WITH_OTHER_ACCOUNTS');
    }

    await Referral.updateOne(
      { referredUser: newId },
      {
        $setOnInsert: {
          referrer: referrerId,
          referredUser: newId,
          referrerRole: roleOf(referrer.role),
          referredRole: roleOf(newUser.role),
          status: 'REGISTERED',
          flags,
          signupIp: meta.ip || '',
          signupDeviceId: meta.deviceId || '',
        },
      },
      { upsert: true },
    );

    const settings = await SettingsServices.getReferralSettings();
    const joinedAs = newUser.role === USER_ROLES.ARTISAN ? 'professional' : 'customer';
    await NotificationServices.createNotification({
      receiver: referrerId,
      title: 'New referral joined 🎉',
      message: settings.enabled
        ? `${newUser.name} joined Nutsumo as a ${joinedAs} using your link. You earn a reward when they complete their first job.`
        : `${newUser.name} joined Nutsumo as a ${joinedAs} using your link.`,
      refId: newId,
      path: referrer.role === USER_ROLES.ARTISAN ? '/pro/referrals' : '/account/referrals',
      seen: false,
      type: 'referral',
    } as any);
  } catch (error: any) {
    logger.error(`[Referral] Signup hook failed: ${error?.message || error}`);
  }
};

const validateCode = async (code: string) => {
  const normalized = normalizeReferralCode(code);
  if (!normalized) return { valid: false };
  const referrer = await User.findOne({ referralCode: normalized, ...REFERRER_FILTER }).select('name image').lean();
  if (!referrer) return { valid: false };
  const settings = await SettingsServices.getReferralSettings();
  return {
    valid: true,
    referralCode: normalized,
    referrer: { name: referrer.name, image: referrer.image },
    welcomeRewardPercent: settings.enabled ? ReferralRewardServices.sharesFor(settings).referee : 0,
  };
};

const logInvite = async (userId: string, channel?: string) => {
  const c = (INVITE_CHANNELS as readonly string[]).includes(String(channel)) ? (channel as InviteChannel) : 'OTHER';
  await ReferralInvite.create({ user: new Types.ObjectId(userId), channel: c });
  return { channel: c };
};

/** Everything the referral dashboard needs in one call. */
const getMyReferralSummary = async (userId: string) => {
  const code = await ensureReferralCode(userId);
  const me = new Types.ObjectId(userId);
  const [user, invitesSent, registrations, byRole, firstJobCompleted, wallet, publicSettings, myReferral] =
    await Promise.all([
      User.findById(userId).select('role referredBy referredAt').populate('referredBy', 'name image role').lean(),
      ReferralInvite.countDocuments({ user: me }),
      User.countDocuments({ referredBy: me }),
      User.aggregate<{ _id: string; count: number }>([
        { $match: { referredBy: me } },
        { $group: { _id: '$role', count: { $sum: 1 } } },
      ]),
      Referral.countDocuments({ referrer: me, status: 'QUALIFIED' }),
      ReferralRewardServices.getWallet(userId),
      SettingsServices.getPublicSettings(),
      Referral.findOne({ referredUser: me }).select('status qualifiedAt').lean(),
    ]);
  const campaigns = await ReferralRewardServices.getCampaignsForUser(userId, user?.role || '');
  const count = (role: string) => byRole.find(r => r._id === role)?.count || 0;
  const rejected = await Referral.countDocuments({ referrer: me, status: 'REJECTED' });
  const link = referralLink(code);

  return {
    referralCode: code,
    referralLink: link,
    shareMessage: `Join me on Nutsumo to hire trusted professionals or find work near you. Sign up with my link: ${link}`,
    program: publicSettings.referral,
    stats: {
      invitesSent,
      registrations: Math.max(0, registrations - rejected),
      customersReferred: count(USER_ROLES.USER),
      jobSeekersReferred: count(USER_ROLES.ARTISAN),
      firstJobCompleted,
      conversionRate: registrations ? Number(((firstJobCompleted / registrations) * 100).toFixed(1)) : 0,
    },
    wallet,
    campaigns,
    referredBy: user?.referredBy || null,
    referredAt: user?.referredAt || null,
    /** When I joined through someone's link: whether my welcome reward is still to come. */
    myWelcome: user?.referredBy
      ? { status: myReferral?.status || 'REGISTERED', qualifiedAt: myReferral?.qualifiedAt || null }
      : null,
  };
};

/** People the user referred, with where each one is in the journey. No email/phone. */
const getMyReferrals = async (userId: string, query: Record<string, unknown>) => {
  const { limit, page, skip } = paging(query);
  const me = new Types.ObjectId(userId);
  const filter: Record<string, unknown> = { referredBy: me };
  if (query.role === USER_ROLES.USER || query.role === USER_ROLES.ARTISAN) filter.role = query.role;

  const [items, total] = await Promise.all([
    User.find(filter)
      .select('name image role verified identityStatus referredAt createdAt')
      .sort({ referredAt: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    User.countDocuments(filter),
  ]);
  const ids = items.map(u => u._id);
  const [rows, earnings] = await Promise.all([
    Referral.find({ referredUser: { $in: ids } }).select('referredUser status qualifiedAt').lean(),
    ReferralEarning.find({ user: me, kind: 'REFERRER_REWARD' })
      .populate({ path: 'referral', select: 'referredUser', match: { referredUser: { $in: ids } } })
      .select('referral amount status')
      .lean(),
  ]);
  const rowByUser = new Map(rows.map(r => [String(r.referredUser), r]));
  const earningByUser = new Map(
    earnings.filter(e => e.referral).map(e => [String((e.referral as any).referredUser), e]),
  );

  return {
    referrals: items.map(u => {
      const row = rowByUser.get(String(u._id));
      const earning = earningByUser.get(String(u._id));
      const verified = !!u.verified && (u.role !== USER_ROLES.ARTISAN || u.identityStatus === 'verified');
      return {
        _id: u._id,
        name: u.name,
        image: u.image,
        role: u.role,
        verified,
        status: row?.status || 'REGISTERED',
        firstJobCompletedAt: row?.qualifiedAt || null,
        reward: earning ? { amount: earning.amount, status: earning.status } : null,
        joinedAt: u.referredAt || (u as any).createdAt,
      };
    }),
    pagination: { page, limit, total, totalPage: Math.ceil(total / limit) || 1 },
  };
};

/* ------------------------------------------------------------------ */
/* Admin                                                                */
/* ------------------------------------------------------------------ */

/** Creates referral rows for users who joined through a link before rows existed. */
const backfillLegacyReferrals = async () => {
  try {
    const known = await Referral.distinct('referredUser');
    const legacy = await User.find({ referredBy: { $ne: null }, _id: { $nin: known } })
      .select('_id role referredBy referredAt createdAt')
      .limit(5000)
      .lean();
    if (!legacy.length) return 0;
    const referrers = await User.find({ _id: { $in: legacy.map(u => u.referredBy) } }).select('role').lean();
    const roleById = new Map(referrers.map(r => [String(r._id), r.role]));
    const docs = legacy
      .filter(u => roleById.has(String(u.referredBy)))
      .map(u => ({
        referrer: u.referredBy,
        referredUser: u._id,
        referrerRole: roleOf(roleById.get(String(u.referredBy))),
        referredRole: roleOf(u.role),
        status: 'REGISTERED',
        createdAt: u.referredAt || (u as any).createdAt,
      }));
    if (docs.length) await Referral.insertMany(docs, { ordered: false }).catch(() => undefined);
    logger.info(`[Referral] Backfilled ${docs.length} referral rows`);
    return docs.length;
  } catch (error: any) {
    logger.warn(`[Referral] Backfill failed: ${error?.message || error}`);
    return 0;
  }
};

const getAllReferralsAdmin = async (query: Record<string, unknown>) => {
  const { limit, page, skip } = paging(query);
  const filter: Record<string, any> = {};
  if (query.role === 'USER' || query.role === 'ARTISAN') filter.referredRole = query.role;
  if ((REFERRAL_STATUSES as readonly string[]).includes(String(query.status))) filter.status = query.status;
  if (query.flagged === 'true') filter['flags.0'] = { $exists: true };
  if (query.referrer && Types.ObjectId.isValid(String(query.referrer))) {
    filter.referrer = new Types.ObjectId(String(query.referrer));
  }
  const term = String(query.searchTerm || '').trim();
  if (term) {
    const rx = new RegExp(escapeRegex(term), 'i');
    const users = await User.find({ $or: [{ name: rx }, { email: rx }, { referralCode: rx }] })
      .select('_id')
      .limit(200)
      .lean();
    const ids = users.map(u => u._id);
    filter.$or = [{ referrer: { $in: ids } }, { referredUser: { $in: ids } }];
  }

  const [items, total] = await Promise.all([
    Referral.find(filter)
      .populate('referrer', 'name email image role referralCode')
      .populate('referredUser', 'name email image role status verified identityStatus createdAt')
      .populate('qualifyingBooking', 'bookingNumber totalAmount')
      .populate('updatedBy', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Referral.countDocuments(filter),
  ]);

  return { referrals: items, pagination: { page, limit, total, totalPage: Math.ceil(total / limit) || 1 } };
};

const adminReferralAction = async (
  referralId: string,
  adminId: string,
  payload: { action: 'REJECT' | 'RESTORE' | 'CLEAR_FLAGS'; note?: string },
) => {
  const referral = await Referral.findById(referralId);
  if (!referral) throw new ApiError(StatusCodes.NOT_FOUND, 'Referral not found');
  referral.updatedBy = new Types.ObjectId(adminId);

  if (payload.action === 'REJECT') {
    if (referral.status === 'REJECTED') throw new ApiError(StatusCodes.BAD_REQUEST, 'This referral is already rejected.');
    const reason = payload.note?.trim();
    if (!reason) throw new ApiError(StatusCodes.BAD_REQUEST, 'Add a reason.');
    referral.status = 'REJECTED';
    referral.rejectedAt = new Date();
    referral.rejectionReason = reason;
    await referral.save();
    const cancelled = await ReferralRewardServices.cancelForReferral(referral._id as Types.ObjectId, reason, adminId);
    return { referral, rewardsCancelled: cancelled };
  }

  if (payload.action === 'RESTORE') {
    if (referral.status !== 'REJECTED') throw new ApiError(StatusCodes.BAD_REQUEST, 'Only a rejected referral can be restored.');
    // Rewards that were cancelled stay cancelled; a restored referral can still qualify if it never did.
    referral.status = referral.qualifyingBooking ? 'QUALIFIED' : 'REGISTERED';
    referral.rejectedAt = null;
    referral.rejectionReason = payload.note?.trim() || '';
    await referral.save();
    return { referral, rewardsCancelled: 0 };
  }

  referral.flags = [];
  await referral.save();
  return { referral, rewardsCancelled: 0 };
};

const getReferralStatsAdmin = async () => {
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);

  const [total, thisMonth, byStatus, byRole, flagged, invites, totals, topReferrers, activeReferrers] =
    await Promise.all([
      Referral.countDocuments(),
      Referral.countDocuments({ createdAt: { $gte: monthStart } }),
      Referral.aggregate<{ _id: string; count: number }>([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      Referral.aggregate<{ _id: string; count: number }>([{ $group: { _id: '$referredRole', count: { $sum: 1 } } }]),
      Referral.countDocuments({ 'flags.0': { $exists: true }, status: { $ne: 'REJECTED' } }),
      ReferralInvite.countDocuments(),
      ReferralRewardServices.getRewardTotals(),
      Referral.aggregate([
        { $match: { status: { $ne: 'REJECTED' } } },
        {
          $group: {
            _id: '$referrer',
            registrations: { $sum: 1 },
            qualified: { $sum: { $cond: [{ $eq: ['$status', 'QUALIFIED'] }, 1, 0] } },
          },
        },
        { $sort: { qualified: -1, registrations: -1 } },
        { $limit: 10 },
        {
          $lookup: {
            from: User.collection.name,
            localField: '_id',
            foreignField: '_id',
            as: 'user',
            pipeline: [{ $project: { name: 1, email: 1, image: 1, role: 1, referralCode: 1 } }],
          },
        },
        { $unwind: '$user' },
        {
          $lookup: {
            from: ReferralEarning.collection.name,
            let: { uid: '$_id' },
            as: 'earned',
            pipeline: [
              { $match: { $expr: { $eq: ['$user', '$$uid'] }, status: { $in: ['PENDING', 'UNDER_REVIEW', 'AVAILABLE'] } } },
              { $group: { _id: null, amount: { $sum: '$amount' } } },
            ],
          },
        },
        {
          $project: {
            _id: 0,
            user: 1,
            registrations: 1,
            qualified: 1,
            earned: { $ifNull: [{ $arrayElemAt: ['$earned.amount', 0] }, 0] },
          },
        },
      ]),
      Referral.distinct('referrer'),
    ]);

  const status = (s: string) => byStatus.find(r => r._id === s)?.count || 0;
  const role = (r: string) => byRole.find(x => x._id === r)?.count || 0;
  const qualified = status('QUALIFIED');

  return {
    totalReferrals: total,
    referralsThisMonth: thisMonth,
    customersReferred: role('USER'),
    jobSeekersReferred: role('ARTISAN'),
    registered: status('REGISTERED'),
    qualified,
    rejected: status('REJECTED'),
    flagged,
    invitesSent: invites,
    conversionRate: total ? Number(((qualified / total) * 100).toFixed(1)) : 0,
    activeReferrers: activeReferrers.length,
    rewards: totals,
    topReferrers,
  };
};

export const ReferralServices = {
  ensureReferralCode,
  resolveReferrer,
  recordDevice,
  onReferredSignup,
  validateCode,
  logInvite,
  getMyReferralSummary,
  getMyReferrals,
  backfillLegacyReferrals,
  getAllReferralsAdmin,
  adminReferralAction,
  getReferralStatsAdmin,
};
