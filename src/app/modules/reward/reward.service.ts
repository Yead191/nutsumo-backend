import { StatusCodes } from 'http-status-codes';
import { Types } from 'mongoose';
import ApiError from '../../../errors/ApiError';
import { logger } from '../../../shared/logger';
import { User } from '../user/user.model';
import { NotificationServices } from '../notification/notification.service';
import { SettingsServices } from '../settings/settings.service';
import { IRewardSettings } from '../settings/settings.interface';
import {
  REWARD_TX_TYPES,
  RewardAccount,
  RewardTier,
  RewardTransaction,
  RewardTxType,
} from './reward.model';

/*
 * Nutsumo Rewards (customer loyalty).
 *
 * - Earn: when a booking's payout is released (the job is done and paid), the
 *   customer earns pointsPerCedi x job amount x tier multiplier.
 * - Spend: at checkout the customer can turn points into a discount (at most
 *   maxRedeemPercent of the booking, at least minRedeemPoints). The points are
 *   taken when the checkout is created and given back if that checkout is
 *   replaced, or if the booking is refunded. Nutsumo pays the discount; the
 *   professional's payout is unchanged.
 * - Tiers: Bronze, Silver and Gold, by lifetime points. Higher tiers earn more.
 */

const money = (value: number) => Math.round((Number(value) || 0) * 100) / 100;
const oid = (id: Types.ObjectId | string) => (typeof id === 'string' ? new Types.ObjectId(id) : id);

const TIER_LABEL: Record<RewardTier, string> = { BRONZE: 'Bronze', SILVER: 'Silver', GOLD: 'Gold' };

export const tierFor = (lifetimePoints: number, s: IRewardSettings) => {
  const tiers = [
    { key: 'BRONZE' as RewardTier, name: TIER_LABEL.BRONZE, threshold: 0, multiplier: 1 },
    { key: 'SILVER' as RewardTier, name: TIER_LABEL.SILVER, threshold: s.silverThreshold, multiplier: s.silverMultiplier },
    { key: 'GOLD' as RewardTier, name: TIER_LABEL.GOLD, threshold: s.goldThreshold, multiplier: s.goldMultiplier },
  ];
  let index = 0;
  tiers.forEach((t, i) => {
    if (lifetimePoints >= t.threshold) index = i;
  });
  const current = tiers[index];
  const next = tiers[index + 1] || null;
  return {
    current,
    next: next
      ? {
          key: next.key,
          name: next.name,
          threshold: next.threshold,
          multiplier: next.multiplier,
          pointsToGo: Math.max(0, next.threshold - lifetimePoints),
          progress: Math.min(1, (lifetimePoints - current.threshold) / Math.max(1, next.threshold - current.threshold)),
        }
      : null,
    tiers,
  };
};

/** Change a balance and write the ledger entry. Never lets a balance go below 0. */
const move = async (args: {
  userId: Types.ObjectId | string;
  points: number;
  type: RewardTxType;
  description: string;
  booking?: Types.ObjectId | string | null;
  createdBy?: Types.ObjectId | string | null;
  /** Count the change towards the tier (earnings, bonuses, reversals). */
  lifetime?: boolean;
  redeemed?: number;
}) => {
  const user = oid(args.userId);
  const points = Math.trunc(args.points);
  if (!points) return null;
  await RewardAccount.updateOne({ user }, { $setOnInsert: { user } }, { upsert: true });
  const inc: Record<string, number> = { points };
  if (args.lifetime) inc.lifetimePoints = points;
  if (args.redeemed) inc.redeemedPoints = args.redeemed;
  const filter: Record<string, unknown> = { user };
  if (points < 0) filter.points = { $gte: -points };
  if (args.lifetime && points < 0) filter.lifetimePoints = { $gte: -points };
  const account = await RewardAccount.findOneAndUpdate(filter, { $inc: inc }, { new: true });
  if (!account) return null;
  await RewardTransaction.create({
    user,
    type: args.type,
    points,
    balanceAfter: account.points,
    booking: args.booking ? oid(args.booking) : null,
    description: args.description,
    createdBy: args.createdBy ? oid(args.createdBy) : null,
  });
  return account;
};

/** The customer's account, created on first use (with the welcome bonus, if any). */
const ensureAccount = async (userId: string) => {
  const user = oid(userId);
  const s = await SettingsServices.getRewardSettings();
  await RewardAccount.updateOne({ user }, { $setOnInsert: { user } }, { upsert: true });
  if (s.enabled && s.welcomeBonusPoints > 0) {
    const claimed = await RewardAccount.findOneAndUpdate(
      { user, welcomeGranted: { $ne: true } },
      { $set: { welcomeGranted: true } },
    );
    if (claimed) {
      await move({
        userId: user,
        points: s.welcomeBonusPoints,
        type: REWARD_TX_TYPES.BONUS,
        description: 'Welcome to Nutsumo Rewards',
        lifetime: true,
      });
    }
  }
  return RewardAccount.findOne({ user }).lean();
};

/** How many points a booking of `amount` can use, and the discount they give. */
const redemptionFor = (balance: number, amount: number, s: IRewardSettings) => {
  if (!s.enabled || s.pointValue <= 0 || amount <= 0) return { points: 0, discount: 0 };
  const maxDiscount = (amount * s.maxRedeemPercent) / 100;
  const points = Math.floor(Math.min(balance, maxDiscount / s.pointValue));
  if (points < Math.max(1, s.minRedeemPoints)) return { points: 0, discount: 0 };
  return { points, discount: money(points * s.pointValue) };
};

/** Everything the Rewards screen needs. */
const getMyRewards = async (userId: string) => {
  const s = await SettingsServices.getRewardSettings();
  const account = await ensureAccount(userId);
  const points = account?.points || 0;
  const lifetimePoints = account?.lifetimePoints || 0;
  const tier = tierFor(lifetimePoints, s);
  const recent = await RewardTransaction.find({ user: oid(userId) })
    .sort({ createdAt: -1 })
    .limit(10)
    .populate('booking', 'bookingNumber')
    .lean();
  return {
    enabled: s.enabled,
    points,
    lifetimePoints,
    redeemedPoints: account?.redeemedPoints || 0,
    /** What the balance is worth at checkout, in GH₵. */
    pointsValue: money(points * s.pointValue),
    tier: { key: tier.current.key, name: tier.current.name, multiplier: tier.current.multiplier },
    nextTier: tier.next,
    tiers: tier.tiers,
    canRedeem: s.enabled && points >= s.minRedeemPoints,
    rules: {
      pointsPerCedi: s.pointsPerCedi,
      pointValue: s.pointValue,
      minRedeemPoints: s.minRedeemPoints,
      maxRedeemPercent: s.maxRedeemPercent,
      welcomeBonusPoints: s.welcomeBonusPoints,
    },
    recent,
  };
};

const getMyHistory = async (userId: string, query: Record<string, any>) => {
  const limit = Math.min(50, Math.max(1, Number(query.limit) || 20));
  const page = Math.max(1, Number(query.page) || 1);
  const filter = { user: oid(userId) };
  const [items, total] = await Promise.all([
    RewardTransaction.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('booking', 'bookingNumber')
      .lean(),
    RewardTransaction.countDocuments(filter),
  ]);
  return { items, pagination: { total, page, limit, totalPage: Math.ceil(total / limit) || 1 } };
};

/** What the customer would save by using points on this booking (nothing is changed). */
const previewForBooking = async (userId: string, booking: { totalAmount: number; rewardPointsRedeemed?: number }) => {
  const s = await SettingsServices.getRewardSettings();
  const account = await ensureAccount(userId);
  // Points already held by this booking's checkout count as available again.
  const balance = (account?.points || 0) + (booking.rewardPointsRedeemed || 0);
  const r = redemptionFor(balance, booking.totalAmount, s);
  return {
    enabled: s.enabled,
    balance,
    points: r.points,
    discount: r.discount,
    amountPayable: money(booking.totalAmount - r.discount),
    minRedeemPoints: s.minRedeemPoints,
    maxRedeemPercent: s.maxRedeemPercent,
  };
};

type CheckoutBooking = {
  _id: any;
  bookingNumber: string;
  totalAmount: number;
  rewardPointsRedeemed?: number;
  rewardDiscount?: number;
  discountAmount?: number;
  amountPayable?: number | null;
};

/** Give back points a booking is holding and clear its discount. Mutates `booking` (caller saves). */
const releaseForBooking = async (booking: CheckoutBooking, userId: string, reason: string) => {
  const held = booking.rewardPointsRedeemed || 0;
  if (held > 0) {
    await move({
      userId,
      points: held,
      type: REWARD_TX_TYPES.RELEASE,
      description: reason,
      booking: booking._id,
      redeemed: -held,
    });
  }
  booking.rewardPointsRedeemed = 0;
  booking.rewardDiscount = 0;
  booking.discountAmount = 0;
  booking.amountPayable = booking.totalAmount;
};

/**
 * Sets a booking's discount for a new checkout. Any points an earlier checkout
 * held are given back first, then (if asked) the best allowed amount is taken.
 * Mutates `booking`; the caller saves it.
 */
const applyToCheckout = async (booking: CheckoutBooking, userId: string, redeem: boolean) => {
  if (booking.rewardPointsRedeemed) {
    await releaseForBooking(booking, userId, `Checkout for booking #${booking.bookingNumber} changed`);
  }
  if (!redeem) return { points: 0, discount: 0 };
  const s = await SettingsServices.getRewardSettings();
  const account = await ensureAccount(userId);
  const r = redemptionFor(account?.points || 0, booking.totalAmount, s);
  if (!r.points) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      s.enabled
        ? `You need at least ${s.minRedeemPoints} Nutsumo Rewards points to get a discount.`
        : 'Nutsumo Rewards is paused right now.',
    );
  }
  const taken = await move({
    userId,
    points: -r.points,
    type: REWARD_TX_TYPES.REDEEM,
    description: `GH₵${r.discount.toFixed(2)} off booking #${booking.bookingNumber}`,
    booking: booking._id,
    redeemed: r.points,
  });
  if (!taken) throw new ApiError(StatusCodes.CONFLICT, 'Your points balance changed. Please try again.');
  booking.rewardPointsRedeemed = r.points;
  booking.rewardDiscount = r.discount;
  booking.discountAmount = r.discount;
  booking.amountPayable = money(booking.totalAmount - r.discount);
  return r;
};

/** Points for a completed, paid booking. Runs once per booking. */
const earnForBooking = async (booking: { _id: any; customer: any; totalAmount: number; bookingNumber?: string }) => {
  try {
    const s = await SettingsServices.getRewardSettings();
    if (!s.enabled || s.pointsPerCedi <= 0) return;
    const already = await RewardTransaction.exists({ booking: booking._id, type: REWARD_TX_TYPES.EARN });
    if (already) return;
    const customerId = String(booking.customer?._id || booking.customer);
    const account = await ensureAccount(customerId);
    const before = tierFor(account?.lifetimePoints || 0, s);
    const points = Math.floor(booking.totalAmount * s.pointsPerCedi * before.current.multiplier);
    if (points <= 0) return;
    const updated = await move({
      userId: customerId,
      points,
      type: REWARD_TX_TYPES.EARN,
      description: `Booking #${booking.bookingNumber || ''} completed`.trim(),
      booking: booking._id,
      lifetime: true,
    });
    const { Booking } = await import('../booking/booking.model');
    await Booking.updateOne({ _id: booking._id }, { $set: { rewardPointsEarned: points } });

    const after = tierFor(updated?.lifetimePoints || 0, s);
    const levelledUp = after.current.key !== before.current.key;
    await NotificationServices.createNotification({
      receiver: oid(customerId),
      title: levelledUp ? `You reached ${after.current.name}! 🏆` : `+${points} Nutsumo Rewards points ✨`,
      message: levelledUp
        ? `You now earn ${after.current.multiplier}x points on every booking. You have ${updated?.points ?? points} points to spend.`
        : `You earned ${points} points for booking #${booking.bookingNumber}. Use them for a discount on your next job.`,
      refId: booking._id,
      path: '/rewards',
      seen: false,
    } as any);
  } catch (error: any) {
    logger.warn(`[Rewards] Could not award points for booking ${booking?._id}: ${error?.message || error}`);
  }
};

/** A refunded booking gives back the points spent on it and takes back the points it earned. */
const onBookingRefunded = async (booking: CheckoutBooking & { customer: any; rewardPointsEarned?: number }) => {
  try {
    const customerId = String(booking.customer?._id || booking.customer);
    const spent = booking.rewardPointsRedeemed || 0;
    if (spent > 0) {
      await move({
        userId: customerId,
        points: spent,
        type: REWARD_TX_TYPES.RELEASE,
        description: `Booking #${booking.bookingNumber} refunded: points returned`,
        booking: booking._id,
        redeemed: -spent,
      });
    }
    const earned = booking.rewardPointsEarned || 0;
    if (earned > 0) {
      const account = await RewardAccount.findOne({ user: oid(customerId) }).lean();
      const take = Math.min(earned, account?.points || 0, account?.lifetimePoints || 0);
      if (take > 0) {
        await move({
          userId: customerId,
          points: -take,
          type: REWARD_TX_TYPES.REVERSE,
          description: `Booking #${booking.bookingNumber} refunded: points earned removed`,
          booking: booking._id,
          lifetime: true,
        });
      }
    }
  } catch (error: any) {
    logger.warn(`[Rewards] Could not settle points for refunded booking ${booking?._id}: ${error?.message || error}`);
  }
};

/* ---------------- Admin ---------------- */

const getOverviewAdmin = async () => {
  const s = await SettingsServices.getRewardSettings();
  const [totals, byType, tierCounts] = await Promise.all([
    RewardAccount.aggregate([
      {
        $group: {
          _id: null,
          members: { $sum: 1 },
          outstanding: { $sum: '$points' },
          lifetime: { $sum: '$lifetimePoints' },
          redeemed: { $sum: '$redeemedPoints' },
        },
      },
    ]),
    RewardTransaction.aggregate([{ $group: { _id: '$type', points: { $sum: '$points' }, count: { $sum: 1 } } }]),
    RewardAccount.aggregate([
      {
        $group: {
          _id: {
            $switch: {
              branches: [
                { case: { $gte: ['$lifetimePoints', s.goldThreshold] }, then: 'GOLD' },
                { case: { $gte: ['$lifetimePoints', s.silverThreshold] }, then: 'SILVER' },
              ],
              default: 'BRONZE',
            },
          },
          count: { $sum: 1 },
        },
      },
    ]),
  ]);
  const t = totals[0] || {};
  const typeMap = Object.fromEntries(byType.map((r: any) => [r._id, { points: r.points, count: r.count }]));
  const tiers = { BRONZE: 0, SILVER: 0, GOLD: 0 } as Record<string, number>;
  tierCounts.forEach((r: any) => (tiers[r._id] = r.count));
  return {
    members: t.members || 0,
    outstandingPoints: t.outstanding || 0,
    /** What the unspent points would cost Nutsumo if all were spent, GH₵. */
    outstandingValue: money((t.outstanding || 0) * s.pointValue),
    lifetimePoints: t.lifetime || 0,
    redeemedPoints: t.redeemed || 0,
    redeemedValue: money((t.redeemed || 0) * s.pointValue),
    byType: typeMap,
    tiers,
    settings: s,
  };
};

const listAccountsAdmin = async (query: Record<string, any>) => {
  const s = await SettingsServices.getRewardSettings();
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
  const page = Math.max(1, Number(query.page) || 1);
  const filter: Record<string, unknown> = {};
  if (query.searchTerm) {
    const rx = new RegExp(String(query.searchTerm).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const users = await User.find({ $or: [{ name: rx }, { email: rx }] }).select('_id').limit(200).lean();
    filter.user = { $in: users.map((u: any) => u._id) };
  }
  const [items, total] = await Promise.all([
    RewardAccount.find(filter)
      .sort({ lifetimePoints: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('user', 'name email image')
      .lean(),
    RewardAccount.countDocuments(filter),
  ]);
  return {
    items: items.map((a: any) => ({
      ...a,
      tier: tierFor(a.lifetimePoints || 0, s).current.key,
      pointsValue: money((a.points || 0) * s.pointValue),
    })),
    pagination: { total, page, limit, totalPage: Math.ceil(total / limit) || 1 },
  };
};

const getUserHistoryAdmin = async (userId: string, query: Record<string, any>) => getMyHistory(userId, query);

const adjustAdmin = async (adminId: string, userId: string, payload: { points: number; reason: string }) => {
  const user = await User.findById(userId).select('_id');
  if (!user) throw new ApiError(StatusCodes.NOT_FOUND, 'User not found');
  await ensureAccount(userId);
  const result = await move({
    userId,
    points: payload.points,
    type: REWARD_TX_TYPES.ADJUST,
    description: payload.reason,
    createdBy: adminId,
    lifetime: payload.points > 0,
  });
  if (!result) throw new ApiError(StatusCodes.BAD_REQUEST, 'The customer does not have that many points to remove.');
  return result;
};

export const RewardServices = {
  getMyRewards,
  getMyHistory,
  previewForBooking,
  applyToCheckout,
  releaseForBooking,
  earnForBooking,
  onBookingRefunded,
  getOverviewAdmin,
  listAccountsAdmin,
  getUserHistoryAdmin,
  adjustAdmin,
};
