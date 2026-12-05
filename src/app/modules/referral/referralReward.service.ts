import { StatusCodes } from 'http-status-codes';
import { Types } from 'mongoose';
import ApiError from '../../../errors/ApiError';
import { USER_ROLES } from '../../../enums/user';
import { logger } from '../../../shared/logger';
import { User } from '../user/user.model';
import { NotificationServices } from '../notification/notification.service';
import { SettingsServices } from '../settings/settings.service';
import { WalletServices } from '../wallet/wallet.service';
import { IReferralRewardSettings } from '../settings/settings.interface';
import {
  CAMPAIGN_TYPES,
  EARNING_KINDS,
  EARNING_STATUSES,
  EarningKind,
  IReferralCampaign,
  IReferralEarning,
  IReferralWithdrawal,
  Referral,
  ReferralCampaign,
  ReferralEarning,
  ReferralFlag,
  ReferralTransaction,
  ReferralTxType,
  ReferralWallet,
  ReferralWithdrawal,
  REFERRAL_WITHDRAWAL_STATUSES,
} from './referral.model';

/*
 * Universal referral rewards.
 *
 * When the referred user's first qualifying job is completed, paid through
 * escrow and its payout released, both people earn a share of Nutsumo's
 * platform fee on that job (default 10% + 10%, never more than 20% together).
 * Rewards wait out a hold period (PENDING) or an admin review (UNDER_REVIEW),
 * then become AVAILABLE in the separate referral wallet and can be withdrawn.
 */

const money = (value: number) => Math.round((Number(value) || 0) * 100) / 100;
const DAY = 24 * 60 * 60 * 1000;
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const oid = (id: Types.ObjectId | string) => (typeof id === 'string' ? new Types.ObjectId(id) : id);
const paging = (query: Record<string, any>, max = 50, def = 10) => {
  const limit = Math.min(max, Math.max(1, Number(query.limit) || def));
  const page = Math.max(1, Number(query.page) || 1);
  return { limit, page, skip: (page - 1) * limit };
};
const pageInfo = (total: number, page: number, limit: number) => ({
  total,
  page,
  limit,
  totalPage: Math.ceil(total / limit) || 1,
});

const KIND_LABEL: Record<EarningKind, string> = {
  REFERRER_REWARD: 'Referral reward',
  WELCOME_REWARD: 'Welcome reward',
  MILESTONE_BONUS: 'Milestone bonus',
  CAMPAIGN_BONUS: 'Campaign bonus',
};

const referralsPath = async (userId: Types.ObjectId | string) => {
  const u = await User.findById(userId).select('role').lean();
  return u?.role === USER_ROLES.ARTISAN ? '/pro/referrals' : '/account/referrals';
};

const notify = async (receiver: Types.ObjectId | string, title: string, message: string) => {
  try {
    await NotificationServices.createNotification({
      receiver: oid(receiver),
      title,
      message,
      path: await referralsPath(receiver),
      type: 'referral',
      seen: false,
    } as any);
  } catch (error: any) {
    logger.warn(`[Referral] Notification failed: ${error?.message || error}`);
  }
};

/* ------------------------------------------------------------------ */
/* Wallet                                                              */
/* ------------------------------------------------------------------ */

type WalletInc = Partial<Record<'pending' | 'available' | 'lifetimeEarned' | 'withdrawn' | 'reversed', number>>;

const bump = async (userId: Types.ObjectId | string, inc: WalletInc) => {
  const $inc: Record<string, number> = {};
  for (const [k, v] of Object.entries(inc)) if (v) $inc[k] = money(v);
  return ReferralWallet.findOneAndUpdate(
    { user: oid(userId) },
    { $inc, $setOnInsert: { user: oid(userId) } },
    { upsert: true, new: true },
  );
};

const logTx = async (
  userId: Types.ObjectId | string,
  type: ReferralTxType,
  amount: number,
  balanceAfter: number,
  refs: { earning?: Types.ObjectId | null; withdrawal?: Types.ObjectId | null; note?: string } = {},
) => {
  try {
    await ReferralTransaction.create({
      user: oid(userId),
      type,
      amount: money(amount),
      balanceAfter: money(balanceAfter),
      earning: refs.earning || null,
      withdrawal: refs.withdrawal || null,
      note: refs.note || '',
    });
  } catch (error: any) {
    logger.warn(`[Referral] Could not log transaction: ${error?.message || error}`);
  }
};

/* ------------------------------------------------------------------ */
/* Earnings lifecycle                                                   */
/* ------------------------------------------------------------------ */

const createEarning = async (
  params: {
    user: Types.ObjectId | string;
    kind: EarningKind;
    amount: number;
    idempotencyKey: string;
    description: string;
    percent?: number | null;
    platformFeeAmount?: number | null;
    referral?: Types.ObjectId | null;
    booking?: Types.ObjectId | null;
    campaign?: Types.ObjectId | null;
    flags?: ReferralFlag[];
  },
  settings: IReferralRewardSettings,
) => {
  const amount = money(params.amount);
  if (amount <= 0) return null;
  const flags = params.flags || [];
  const needsReview = flags.length > 0 || !settings.autoApprove;
  const now = new Date();

  let earning;
  try {
    earning = await ReferralEarning.create({
      user: oid(params.user),
      kind: params.kind,
      amount,
      percent: params.percent ?? null,
      platformFeeAmount: params.platformFeeAmount ?? null,
      referral: params.referral || null,
      booking: params.booking || null,
      campaign: params.campaign || null,
      status: needsReview ? 'UNDER_REVIEW' : 'PENDING',
      flags,
      availableAt: new Date(now.getTime() + (settings.holdDays || 0) * DAY),
      idempotencyKey: params.idempotencyKey,
      description: params.description,
    });
  } catch (error: any) {
    if (error?.code === 11000) return null; // already created
    throw error;
  }

  const wallet = await bump(params.user, { pending: amount });
  await logTx(params.user, 'REWARD_PENDING', amount, wallet?.available || 0, {
    earning: earning._id as Types.ObjectId,
    note: params.description,
  });

  if (!needsReview && (settings.holdDays || 0) === 0) await releaseEarning(earning._id as Types.ObjectId);
  return earning;
};

/** PENDING / UNDER_REVIEW → AVAILABLE. */
const releaseEarning = async (earningId: Types.ObjectId | string, adminId?: string, note?: string) => {
  const now = new Date();
  const earning = await ReferralEarning.findOneAndUpdate(
    { _id: oid(earningId), status: { $in: ['PENDING', 'UNDER_REVIEW'] } },
    {
      $set: {
        status: 'AVAILABLE',
        releasedAt: now,
        ...(adminId ? { reviewedBy: oid(adminId), reviewedAt: now } : {}),
        ...(note ? { reviewNote: note } : {}),
      },
    },
    { new: true },
  );
  if (!earning) return null;
  const wallet = await bump(earning.user, {
    pending: -earning.amount,
    available: earning.amount,
    lifetimeEarned: earning.amount,
  });
  await logTx(earning.user, 'REWARD_AVAILABLE', earning.amount, wallet?.available || 0, {
    earning: earning._id as Types.ObjectId,
    note: earning.description,
  });
  await notify(
    earning.user,
    'Referral earnings available 💰',
    `GH₵ ${earning.amount.toFixed(2)} (${KIND_LABEL[earning.kind].toLowerCase()}) is now available to withdraw.`,
  );
  return earning;
};

/** PENDING / UNDER_REVIEW → REJECTED, or AVAILABLE → REVERSED. */
const cancelEarning = async (earningId: Types.ObjectId | string, reason: string, adminId?: string) => {
  const now = new Date();
  const review = adminId ? { reviewedBy: oid(adminId), reviewedAt: now } : {};

  const unpaid = await ReferralEarning.findOneAndUpdate(
    { _id: oid(earningId), status: { $in: ['PENDING', 'UNDER_REVIEW'] } },
    { $set: { status: 'REJECTED', reviewNote: reason, ...review } },
    { new: true },
  );
  if (unpaid) {
    const wallet = await bump(unpaid.user, { pending: -unpaid.amount });
    await logTx(unpaid.user, 'REWARD_REJECTED', unpaid.amount, wallet?.available || 0, {
      earning: unpaid._id as Types.ObjectId,
      note: reason,
    });
    return unpaid;
  }

  const paid = await ReferralEarning.findOneAndUpdate(
    { _id: oid(earningId), status: 'AVAILABLE' },
    { $set: { status: 'REVERSED', reviewNote: reason, ...review } },
    { new: true },
  );
  if (paid) {
    // May take the balance below zero when it was already withdrawn: future rewards cover it.
    const wallet = await bump(paid.user, {
      available: -paid.amount,
      lifetimeEarned: -paid.amount,
      reversed: paid.amount,
    });
    await logTx(paid.user, 'REWARD_REVERSED', paid.amount, wallet?.available || 0, {
      earning: paid._id as Types.ObjectId,
      note: reason,
    });
    await notify(
      paid.user,
      'Referral reward reversed',
      `A GH₵ ${paid.amount.toFixed(2)} referral reward was reversed. Reason: ${reason}`,
    );
  }
  return paid;
};

/** Moves rewards whose hold period has ended to the available balance. */
const matureDue = async (userId?: string) => {
  const due = await ReferralEarning.find({
    status: 'PENDING',
    availableAt: { $lte: new Date() },
    ...(userId ? { user: oid(userId) } : {}),
  })
    .select('_id')
    .limit(500)
    .lean();
  for (const e of due) {
    try {
      await releaseEarning(e._id as Types.ObjectId);
    } catch (error: any) {
      logger.warn(`[Referral] Could not release ${e._id}: ${error?.message || error}`);
    }
  }
  return due.length;
};

/* ------------------------------------------------------------------ */
/* Qualification                                                        */
/* ------------------------------------------------------------------ */

const isVerified = (u: { verified?: boolean; role?: string; identityStatus?: string } | null) =>
  !!u?.verified && (u.role !== USER_ROLES.ARTISAN || u.identityStatus === 'verified');

/** The referral row for a referred user, created on the fly for users who joined before rows existed. */
const ensureReferralFor = async (userId: Types.ObjectId | string) => {
  const existing = await Referral.findOne({ referredUser: oid(userId) });
  if (existing) return existing;
  const user = await User.findById(userId).select('referredBy role').lean();
  if (!user?.referredBy) return null;
  const referrer = await User.findById(user.referredBy).select('role').lean();
  if (!referrer) return null;
  try {
    return await Referral.create({
      referrer: user.referredBy,
      referredUser: oid(userId),
      referrerRole: referrer.role === USER_ROLES.ARTISAN ? 'ARTISAN' : 'USER',
      referredRole: user.role === USER_ROLES.ARTISAN ? 'ARTISAN' : 'USER',
    });
  } catch (error: any) {
    if (error?.code === 11000) return Referral.findOne({ referredUser: oid(userId) });
    throw error;
  }
};

/** Split the platform fee shares so they never exceed the combined cap. */
const sharesFor = (settings: IReferralRewardSettings) => {
  const cap = Math.min(20, settings.maxCombinedPercent ?? 20);
  let referrer = Math.max(0, settings.referrerRewardPercent || 0);
  let referee = Math.max(0, settings.refereeRewardPercent || 0);
  if (referrer + referee > cap && referrer + referee > 0) {
    const scale = cap / (referrer + referee);
    referrer = Number((referrer * scale).toFixed(4));
    referee = Number((referee * scale).toFixed(4));
  }
  return { referrer, referee };
};

const activeCampaignFilter = (role: 'USER' | 'ARTISAN') => {
  const now = new Date();
  return {
    active: true,
    audience: { $in: ['ALL', role] },
    $and: [
      { $or: [{ startsAt: null }, { startsAt: { $lte: now } }] },
      { $or: [{ endsAt: null }, { endsAt: { $gte: now } }] },
    ],
  };
};

/** Milestone and promotion bonuses after one of the user's referrals qualified. */
const applyCampaigns = async (
  referral: { _id: Types.ObjectId; referrer: Types.ObjectId; referrerRole: 'USER' | 'ARTISAN' },
  flags: ReferralFlag[],
  settings: IReferralRewardSettings,
) => {
  const campaigns = await ReferralCampaign.find(activeCampaignFilter(referral.referrerRole)).lean();
  for (const c of campaigns) {
    try {
      if (c.type === 'PROMOTION') {
        await createEarning(
          {
            user: referral.referrer,
            kind: 'CAMPAIGN_BONUS',
            amount: c.bonusAmount,
            idempotencyKey: `campaign:${c._id}:referral:${referral._id}`,
            description: `${c.title}: bonus for a successful referral`,
            referral: referral._id,
            campaign: c._id as Types.ObjectId,
            flags,
          },
          settings,
        );
      } else if (c.type === 'MILESTONE' && (c.threshold || 0) > 0) {
        const count = await Referral.countDocuments({
          referrer: referral.referrer,
          status: 'QUALIFIED',
          ...(c.startsAt ? { qualifiedAt: { $gte: c.startsAt } } : {}),
        });
        if (count >= (c.threshold || 0)) {
          const earning = await createEarning(
            {
              user: referral.referrer,
              kind: 'MILESTONE_BONUS',
              amount: c.bonusAmount,
              idempotencyKey: `campaign:${c._id}:user:${referral.referrer}`,
              description: `${c.title}: reached ${c.threshold} successful referrals`,
              campaign: c._id as Types.ObjectId,
            },
            settings,
          );
          if (earning) {
            await notify(
              referral.referrer,
              'Milestone reached 🏆',
              `You reached ${c.threshold} successful referrals and earned a GH₵ ${c.bonusAmount.toFixed(2)} bonus (${c.title}).`,
            );
          }
        }
      }
    } catch (error: any) {
      logger.warn(`[Referral] Campaign ${c._id} failed: ${error?.message || error}`);
    }
  }
};

/**
 * Called when a booking's payout is released (job completed, approved, and
 * escrow paid out). Qualifies the referral of either party if this is their
 * first qualifying job. Never throws.
 */
const onPayoutReleased = async (booking: {
  _id: Types.ObjectId;
  customer: Types.ObjectId;
  artisan: Types.ObjectId;
  totalAmount: number;
  platformServiceFeeAmount?: number;
  platformServiceFeeRate?: number;
  paymentStatus?: string;
}) => {
  try {
    const settings = await SettingsServices.getReferralSettings();
    if (!settings.enabled) return;
    if (booking.paymentStatus && booking.paymentStatus !== 'PAID') return;
    if ((booking.totalAmount || 0) < (settings.minimumJobAmount || 0)) return;

    const fee = money(
      booking.platformServiceFeeAmount ??
        ((booking.totalAmount || 0) * (booking.platformServiceFeeRate || 0)) / 100,
    );
    const shares = sharesFor(settings);

    for (const party of [booking.customer, booking.artisan]) {
      const referral = await ensureReferralFor(party);
      if (!referral || referral.status !== 'REGISTERED') continue;

      const referred = await User.findById(party).select('name verified role identityStatus status').lean();
      if (!referred || referred.status === 'blocked') continue;
      if (settings.requireVerification && !isVerified(referred as any)) continue;

      const flags = new Set<ReferralFlag>(referral.flags || []);
      const other = String(party) === String(booking.customer) ? booking.artisan : booking.customer;
      if (String(other) === String(referral.referrer)) flags.add('JOB_WITH_REFERRER');
      if (settings.monthlyReferralLimit > 0) {
        const monthStart = new Date();
        monthStart.setDate(1);
        monthStart.setHours(0, 0, 0, 0);
        const thisMonth = await Referral.countDocuments({
          referrer: referral.referrer,
          status: 'QUALIFIED',
          qualifiedAt: { $gte: monthStart },
        });
        if (thisMonth >= settings.monthlyReferralLimit) flags.add('MONTHLY_LIMIT_REACHED');
      }
      const flagList = [...flags];

      const qualified = await Referral.findOneAndUpdate(
        { _id: referral._id, status: 'REGISTERED' },
        {
          $set: {
            status: 'QUALIFIED',
            qualifiedAt: new Date(),
            qualifyingBooking: booking._id,
            platformFeeAmount: fee,
            flags: flagList,
          },
        },
        { new: true },
      );
      if (!qualified) continue;

      const referrer = await User.findById(qualified.referrer).select('name status').lean();
      const referredName = referred.name || 'Someone you invited';

      if (referrer && referrer.status !== 'blocked') {
        const amount = money((fee * shares.referrer) / 100);
        const earning = await createEarning(
          {
            user: qualified.referrer,
            kind: 'REFERRER_REWARD',
            amount,
            percent: shares.referrer,
            platformFeeAmount: fee,
            referral: qualified._id as Types.ObjectId,
            booking: booking._id,
            flags: flagList,
            idempotencyKey: `referral:${qualified._id}:referrer`,
            description: `${referredName} completed their first job`,
          },
          settings,
        );
        await notify(
          qualified.referrer,
          'Your referral completed their first job 🎉',
          earning
            ? `${referredName} completed their first job on Nutsumo. You earned GH₵ ${amount.toFixed(2)}${
                earning.status === 'UNDER_REVIEW' ? ' (being reviewed)' : `, available after ${settings.holdDays} day(s)`
              }.`
            : `${referredName} completed their first job on Nutsumo.`,
        );
      }

      const welcome = money((fee * shares.referee) / 100);
      const welcomeEarning = await createEarning(
        {
          user: party,
          kind: 'WELCOME_REWARD',
          amount: welcome,
          percent: shares.referee,
          platformFeeAmount: fee,
          referral: qualified._id as Types.ObjectId,
          booking: booking._id,
          flags: flagList,
          idempotencyKey: `referral:${qualified._id}:welcome`,
          description: 'Welcome reward for your first completed job',
        },
        settings,
      );
      if (welcomeEarning) {
        await notify(
          party,
          'You earned a welcome reward 🎁',
          `Thanks for completing your first job on Nutsumo. GH₵ ${welcome.toFixed(2)} was added to your referral wallet${
            welcomeEarning.status === 'UNDER_REVIEW' ? ' (being reviewed)' : ''
          }.`,
        );
      }

      await applyCampaigns(
        {
          _id: qualified._id as Types.ObjectId,
          referrer: qualified.referrer,
          referrerRole: qualified.referrerRole,
        },
        flagList,
        settings,
      );
    }
  } catch (error: any) {
    logger.warn(`[Referral] Payout hook failed: ${error?.message || error}`);
  }
};

/** A booking was refunded: take back every reward it produced. Never throws. */
const onBookingRefunded = async (bookingId: Types.ObjectId | string) => {
  try {
    const rows = await ReferralEarning.find({
      booking: oid(bookingId),
      status: { $in: ['PENDING', 'UNDER_REVIEW', 'AVAILABLE'] },
    }).select('_id');
    for (const row of rows) await cancelEarning(row._id as Types.ObjectId, 'The qualifying job was refunded');
  } catch (error: any) {
    logger.warn(`[Referral] Refund hook failed: ${error?.message || error}`);
  }
};

/** Cancel / reverse every reward tied to a referral (fraud). */
const cancelForReferral = async (referralId: Types.ObjectId | string, reason: string, adminId?: string) => {
  const rows = await ReferralEarning.find({
    referral: oid(referralId),
    status: { $in: ['PENDING', 'UNDER_REVIEW', 'AVAILABLE'] },
  }).select('_id');
  for (const row of rows) await cancelEarning(row._id as Types.ObjectId, reason, adminId);
  return rows.length;
};

/* ------------------------------------------------------------------ */
/* Wallet reads                                                         */
/* ------------------------------------------------------------------ */

const getWallet = async (userId: string) => {
  await matureDue(userId);
  const [wallet, settings, review] = await Promise.all([
    ReferralWallet.findOne({ user: oid(userId) }).lean(),
    SettingsServices.getReferralSettings(),
    ReferralEarning.aggregate([
      { $match: { user: oid(userId), status: 'UNDER_REVIEW' } },
      { $group: { _id: null, amount: { $sum: '$amount' } } },
    ]),
  ]);
  const underReview = money(review[0]?.amount || 0);
  const available = money(wallet?.available || 0);
  return {
    pending: money((wallet?.pending || 0) - underReview),
    underReview,
    available,
    lifetimeEarned: money(wallet?.lifetimeEarned || 0),
    withdrawn: money(wallet?.withdrawn || 0),
    reversed: money(wallet?.reversed || 0),
    currency: 'GHS',
    minimumWithdrawal: settings.minimumWithdrawal,
    canWithdraw: available >= settings.minimumWithdrawal && available > 0,
  };
};

const getMyEarnings = async (userId: string, query: Record<string, any>) => {
  const { limit, page, skip } = paging(query);
  const filter: Record<string, any> = { user: oid(userId) };
  if (EARNING_STATUSES.includes(query.status)) filter.status = query.status;
  if (EARNING_KINDS.includes(query.kind)) filter.kind = query.kind;
  const [rows, total] = await Promise.all([
    ReferralEarning.find(filter)
      .select('-idempotencyKey -flags -reviewedBy')
      .populate({ path: 'referral', select: 'referredUser referredRole', populate: { path: 'referredUser', select: 'name image role' } })
      .populate('campaign', 'title type')
      .populate('booking', 'bookingNumber')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    ReferralEarning.countDocuments(filter),
  ]);
  return { earnings: rows, pagination: pageInfo(total, page, limit) };
};

const getMyTransactions = async (userId: string, query: Record<string, any>) => {
  const { limit, page, skip } = paging(query);
  const filter = { user: oid(userId) };
  const [rows, total] = await Promise.all([
    ReferralTransaction.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    ReferralTransaction.countDocuments(filter),
  ]);
  return { transactions: rows, pagination: pageInfo(total, page, limit) };
};

const getMyWithdrawals = async (userId: string, query: Record<string, any>) => {
  const { limit, page, skip } = paging(query);
  const filter = { user: oid(userId) };
  const [rows, total] = await Promise.all([
    ReferralWithdrawal.find(filter).select('-processedBy').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    ReferralWithdrawal.countDocuments(filter),
  ]);
  return { withdrawals: rows, pagination: pageInfo(total, page, limit) };
};

/* ------------------------------------------------------------------ */
/* Withdrawals                                                          */
/* ------------------------------------------------------------------ */

const requestWithdrawal = async (
  userId: string,
  role: string,
  payload: Pick<IReferralWithdrawal, 'amount' | 'method' | 'destination'>,
) => {
  const amount = money(payload.amount);
  const settings = await SettingsServices.getReferralSettings();
  if (amount <= 0) throw new ApiError(StatusCodes.BAD_REQUEST, 'Enter an amount to withdraw.');
  if (amount < settings.minimumWithdrawal) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `The minimum referral withdrawal is GH₵ ${settings.minimumWithdrawal.toFixed(2)}.`,
    );
  }
  if (payload.method === 'NUTSUMO_BALANCE' && role !== USER_ROLES.ARTISAN) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Only professionals can move referral earnings to their Nutsumo balance.');
  }
  const d = payload.destination || {};
  if (payload.method === 'MOMO' && (!d.momoNetwork || !d.momoNumber || !d.accountName)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Add the Mobile Money network, number and account name.');
  }
  if (payload.method === 'BANK' && (!d.bankName || !d.accountNumber || !d.accountName)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Add the bank name, account number and account name.');
  }

  await matureDue(userId);
  const wallet = await ReferralWallet.findOneAndUpdate(
    { user: oid(userId), available: { $gte: amount } },
    { $inc: { available: -amount, withdrawn: amount } },
    { new: true },
  );
  if (!wallet) throw new ApiError(StatusCodes.BAD_REQUEST, 'Not enough available referral earnings.');

  const withdrawal = await ReferralWithdrawal.create({
    user: oid(userId),
    amount,
    method: payload.method,
    destination: payload.method === 'NUTSUMO_BALANCE' ? undefined : d,
  });
  await logTx(userId, 'WITHDRAWAL', amount, wallet.available, {
    withdrawal: withdrawal._id as Types.ObjectId,
    note:
      payload.method === 'NUTSUMO_BALANCE'
        ? 'Moved to your Nutsumo balance'
        : `Withdrawal to ${payload.method === 'MOMO' ? 'Mobile Money' : 'bank account'}`,
  });

  if (payload.method === 'NUTSUMO_BALANCE') {
    try {
      await WalletServices.creditReferralReward({
        artisan: userId,
        amount,
        rewardId: `withdrawal:${withdrawal._id}`,
        note: 'Referral earnings moved to your balance',
      });
      withdrawal.status = 'PAID';
      withdrawal.processedAt = new Date();
      withdrawal.reference = `BALANCE-${String(withdrawal._id).slice(-8).toUpperCase()}`;
      await withdrawal.save();
    } catch (error: any) {
      logger.error(`[Referral] Balance transfer failed: ${error?.message || error}`);
      await returnWithdrawal(withdrawal, 'Could not move the money to your balance. Please try again.');
      throw new ApiError(StatusCodes.INTERNAL_SERVER_ERROR, 'Could not move the money to your balance. Please try again.');
    }
  } else {
    try {
      const user = await User.findById(userId).select('name').lean();
      await NotificationServices.sendNotificationToAdmins({
        title: 'Referral withdrawal requested',
        message: `${user?.name || 'A user'} asked to withdraw GH₵ ${amount.toFixed(2)} of referral earnings.`,
        refId: withdrawal._id,
        path: '/referrals?tab=withdrawals',
      } as any);
    } catch {
      // the admin list still shows it
    }
  }
  return withdrawal;
};

const returnWithdrawal = async (withdrawal: any, reason: string, adminId?: string) => {
  const updated = await ReferralWithdrawal.findOneAndUpdate(
    { _id: withdrawal._id, status: 'REQUESTED' },
    {
      $set: {
        status: 'REJECTED',
        note: reason,
        processedAt: new Date(),
        ...(adminId ? { processedBy: oid(adminId) } : {}),
      },
    },
    { new: true },
  );
  if (!updated) return null;
  const wallet = await bump(updated.user, { available: updated.amount, withdrawn: -updated.amount });
  await logTx(updated.user, 'WITHDRAWAL_RETURNED', updated.amount, wallet?.available || 0, {
    withdrawal: updated._id as Types.ObjectId,
    note: reason,
  });
  return updated;
};

const processWithdrawal = async (
  withdrawalId: string,
  adminId: string,
  payload: { action: 'PAID' | 'REJECT'; reference?: string; note?: string },
) => {
  const withdrawal = await ReferralWithdrawal.findById(withdrawalId);
  if (!withdrawal) throw new ApiError(StatusCodes.NOT_FOUND, 'Withdrawal not found');
  if (withdrawal.status !== 'REQUESTED') {
    throw new ApiError(StatusCodes.BAD_REQUEST, `This withdrawal is already ${withdrawal.status.toLowerCase()}.`);
  }

  if (payload.action === 'PAID') {
    if (!payload.reference?.trim()) {
      throw new ApiError(StatusCodes.BAD_REQUEST, 'Add the payment reference (MoMo or bank transaction id).');
    }
    withdrawal.status = 'PAID';
    withdrawal.reference = payload.reference.trim();
    withdrawal.note = payload.note || '';
    withdrawal.processedBy = oid(adminId);
    withdrawal.processedAt = new Date();
    await withdrawal.save();
    await notify(
      withdrawal.user,
      'Referral withdrawal paid ✅',
      `GH₵ ${withdrawal.amount.toFixed(2)} was sent to your ${withdrawal.method === 'MOMO' ? 'Mobile Money' : 'bank account'}. Reference: ${withdrawal.reference}.`,
    );
    return withdrawal;
  }

  const reason = payload.note?.trim() || 'Rejected by Nutsumo';
  const updated = await returnWithdrawal(withdrawal, reason, adminId);
  await notify(
    withdrawal.user,
    'Referral withdrawal returned',
    `Your GH₵ ${withdrawal.amount.toFixed(2)} withdrawal was not processed and the money is back in your referral wallet. Reason: ${reason}`,
  );
  return updated;
};

/* ------------------------------------------------------------------ */
/* Campaigns                                                            */
/* ------------------------------------------------------------------ */

/** Active campaigns for a user, with their progress towards each milestone. */
const getCampaignsForUser = async (userId: string, role: string) => {
  const audience = role === USER_ROLES.ARTISAN ? 'ARTISAN' : 'USER';
  const campaigns = await ReferralCampaign.find(activeCampaignFilter(audience)).sort({ threshold: 1, createdAt: -1 }).lean();
  return Promise.all(
    campaigns.map(async c => {
      const progress =
        c.type === 'MILESTONE'
          ? await Referral.countDocuments({
              referrer: oid(userId),
              status: 'QUALIFIED',
              ...(c.startsAt ? { qualifiedAt: { $gte: c.startsAt } } : {}),
            })
          : null;
      const achieved =
        c.type === 'MILESTONE'
          ? !!(await ReferralEarning.exists({ idempotencyKey: `campaign:${c._id}:user:${userId}` }))
          : false;
      return {
        _id: c._id,
        title: c.title,
        description: c.description,
        type: c.type,
        threshold: c.threshold,
        bonusAmount: c.bonusAmount,
        startsAt: c.startsAt,
        endsAt: c.endsAt,
        progress,
        achieved,
      };
    }),
  );
};

const listCampaignsAdmin = async () => {
  const campaigns = await ReferralCampaign.find().sort({ createdAt: -1 }).lean();
  const paid = await ReferralEarning.aggregate([
    { $match: { campaign: { $ne: null }, status: { $nin: ['REJECTED', 'REVERSED'] } } },
    { $group: { _id: '$campaign', count: { $sum: 1 }, amount: { $sum: '$amount' } } },
  ]);
  const byId = new Map(paid.map(p => [String(p._id), p]));
  return campaigns.map(c => ({
    ...c,
    bonusesIssued: byId.get(String(c._id))?.count || 0,
    amountIssued: money(byId.get(String(c._id))?.amount || 0),
  }));
};

const validateCampaign = (c: Partial<IReferralCampaign>) => {
  if (c.type && !CAMPAIGN_TYPES.includes(c.type)) throw new ApiError(StatusCodes.BAD_REQUEST, 'Unknown campaign type');
  if (c.type === 'MILESTONE' && !(Number(c.threshold) > 0)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'A milestone needs a number of successful referrals.');
  }
  if (c.startsAt && c.endsAt && new Date(c.endsAt) <= new Date(c.startsAt)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'The end date must be after the start date.');
  }
};

const createCampaign = async (adminId: string, payload: Partial<IReferralCampaign>) => {
  validateCampaign(payload);
  return ReferralCampaign.create({ ...payload, createdBy: oid(adminId) });
};

const updateCampaign = async (id: string, payload: Partial<IReferralCampaign>) => {
  const current = await ReferralCampaign.findById(id).lean();
  if (!current) throw new ApiError(StatusCodes.NOT_FOUND, 'Campaign not found');
  validateCampaign({ ...current, ...payload });
  return ReferralCampaign.findByIdAndUpdate(id, { $set: payload }, { new: true });
};

const deleteCampaign = async (id: string) => {
  const issued = await ReferralEarning.exists({ campaign: oid(id) });
  if (issued) {
    // Keep the history of bonuses already given: just switch it off.
    return ReferralCampaign.findByIdAndUpdate(id, { $set: { active: false } }, { new: true });
  }
  const removed = await ReferralCampaign.findByIdAndDelete(id);
  if (!removed) throw new ApiError(StatusCodes.NOT_FOUND, 'Campaign not found');
  return removed;
};

/* ------------------------------------------------------------------ */
/* Admin: rewards and withdrawals                                       */
/* ------------------------------------------------------------------ */

const userIdsMatching = async (term: string) => {
  const rx = new RegExp(escapeRegex(term.trim()), 'i');
  const users = await User.find({ $or: [{ name: rx }, { email: rx }, { referralCode: rx }] })
    .select('_id')
    .limit(200)
    .lean();
  return users.map(u => u._id);
};

const getEarningsAdmin = async (query: Record<string, any>) => {
  const { limit, page, skip } = paging(query, 100, 12);
  const filter: Record<string, any> = {};
  if (EARNING_STATUSES.includes(query.status)) filter.status = query.status;
  if (EARNING_KINDS.includes(query.kind)) filter.kind = query.kind;
  if (query.flagged === 'true') filter['flags.0'] = { $exists: true };
  if (query.user && Types.ObjectId.isValid(query.user)) filter.user = oid(query.user);
  if (query.searchTerm) filter.user = { $in: await userIdsMatching(String(query.searchTerm)) };

  const [rows, total] = await Promise.all([
    ReferralEarning.find(filter)
      .populate('user', 'name email image role')
      .populate({
        path: 'referral',
        select: 'referrer referredUser status flags signupIp',
        populate: [
          { path: 'referrer', select: 'name email' },
          { path: 'referredUser', select: 'name email' },
        ],
      })
      .populate('booking', 'bookingNumber totalAmount')
      .populate('campaign', 'title')
      .populate('reviewedBy', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    ReferralEarning.countDocuments(filter),
  ]);
  return { earnings: rows, pagination: pageInfo(total, page, limit) };
};

const adminEarningAction = async (
  earningId: string,
  adminId: string,
  payload: { action: 'APPROVE' | 'REJECT' | 'REVIEW' | 'REVERSE'; note?: string },
) => {
  const earning = await ReferralEarning.findById(earningId);
  if (!earning) throw new ApiError(StatusCodes.NOT_FOUND, 'Referral reward not found');
  const note = payload.note?.trim();

  switch (payload.action) {
    case 'APPROVE': {
      if (!['PENDING', 'UNDER_REVIEW'].includes(earning.status)) {
        throw new ApiError(StatusCodes.BAD_REQUEST, `A ${earning.status.toLowerCase()} reward cannot be approved.`);
      }
      return releaseEarning(earning._id as Types.ObjectId, adminId, note || 'Approved by admin');
    }
    case 'REVIEW': {
      if (earning.status !== 'PENDING') {
        throw new ApiError(StatusCodes.BAD_REQUEST, 'Only a pending reward can be put under review.');
      }
      earning.status = 'UNDER_REVIEW';
      earning.reviewNote = note || 'Under investigation';
      earning.reviewedBy = oid(adminId);
      earning.reviewedAt = new Date();
      await earning.save();
      return earning;
    }
    case 'REJECT':
    case 'REVERSE': {
      if (!['PENDING', 'UNDER_REVIEW', 'AVAILABLE'].includes(earning.status)) {
        throw new ApiError(StatusCodes.BAD_REQUEST, `This reward is already ${earning.status.toLowerCase()}.`);
      }
      if (!note) throw new ApiError(StatusCodes.BAD_REQUEST, 'Add a reason.');
      return cancelEarning(earning._id as Types.ObjectId, note, adminId);
    }
    default:
      throw new ApiError(StatusCodes.BAD_REQUEST, 'Unknown action');
  }
};

const getWithdrawalsAdmin = async (query: Record<string, any>) => {
  const { limit, page, skip } = paging(query, 100, 12);
  const filter: Record<string, any> = {};
  if (REFERRAL_WITHDRAWAL_STATUSES.includes(query.status)) filter.status = query.status;
  if (query.searchTerm) filter.user = { $in: await userIdsMatching(String(query.searchTerm)) };
  const [rows, total] = await Promise.all([
    ReferralWithdrawal.find(filter)
      .populate('user', 'name email image role phone')
      .populate('processedBy', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    ReferralWithdrawal.countDocuments(filter),
  ]);
  return { withdrawals: rows, pagination: pageInfo(total, page, limit) };
};

/** Totals for the admin overview. */
const getRewardTotals = async () => {
  const [byStatus, withdrawals] = await Promise.all([
    ReferralEarning.aggregate([{ $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$amount' } } }]),
    ReferralWithdrawal.aggregate([{ $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$amount' } } }]),
  ]);
  const s = (id: string) => byStatus.find(g => g._id === id);
  const w = (id: string) => withdrawals.find(g => g._id === id);
  return {
    issued: money(s('AVAILABLE')?.amount || 0), // earned and released (incl. withdrawn)
    pending: money(s('PENDING')?.amount || 0),
    underReview: { count: s('UNDER_REVIEW')?.count || 0, amount: money(s('UNDER_REVIEW')?.amount || 0) },
    rejected: money(s('REJECTED')?.amount || 0),
    reversed: money(s('REVERSED')?.amount || 0),
    withdrawalsRequested: { count: w('REQUESTED')?.count || 0, amount: money(w('REQUESTED')?.amount || 0) },
    withdrawalsPaid: money(w('PAID')?.amount || 0),
  };
};

/* ------------------------------------------------------------------ */
/* Scheduler                                                            */
/* ------------------------------------------------------------------ */

let schedulerStarted = false;
/** Releases matured rewards every 10 minutes (safe to run in every worker). */
const startScheduler = () => {
  if (schedulerStarted) return;
  schedulerStarted = true;
  const run = () =>
    matureDue().catch(error => logger.warn(`[Referral] Scheduler failed: ${error?.message || error}`));
  setTimeout(run, 30 * 1000);
  setInterval(run, 10 * 60 * 1000).unref?.();
};

export const ReferralRewardServices = {
  onPayoutReleased,
  onBookingRefunded,
  cancelForReferral,
  matureDue,
  getWallet,
  getMyEarnings,
  getMyTransactions,
  getMyWithdrawals,
  requestWithdrawal,
  processWithdrawal,
  getCampaignsForUser,
  listCampaignsAdmin,
  createCampaign,
  updateCampaign,
  deleteCampaign,
  getEarningsAdmin,
  adminEarningAction,
  getWithdrawalsAdmin,
  getRewardTotals,
  startScheduler,
  sharesFor,
};

export type { IReferralEarning };
