import { Types } from 'mongoose';
import { StatusCodes } from 'http-status-codes';
import ApiError from '../../../errors/ApiError';
import { PlatformSettings } from './settings.model';
import config from '../../../config';
import { isPaystackConfigured } from '../../../helpers/paystack';
import {
  CheckoutCurrency,
  IFeeSettings,
  IPaymentSettings,
  IPayoutSettings,
  IPlatformSettings,
  IReferralRewardSettings,
  IRewardSettings,
} from './settings.interface';

export const DEFAULT_PAYOUT_SETTINGS: IPayoutSettings = {
  minimumWithdrawal: 10,
  maximumWithdrawal: 0,
  withdrawalFeeFlat: 0,
  withdrawalFeeRate: 0,
};
export const DEFAULT_REFERRAL_SETTINGS: IReferralRewardSettings = {
  enabled: true,
  referrerRewardPercent: 10,
  refereeRewardPercent: 10,
  maxCombinedPercent: 20,
  holdDays: 7,
  autoApprove: true,
  requireVerification: true,
  minimumJobAmount: 0,
  minimumWithdrawal: 20,
  monthlyReferralLimit: 0,
};

export const DEFAULT_REWARD_SETTINGS: IRewardSettings = {
  enabled: true,
  pointsPerCedi: 1,
  pointValue: 0.01,
  minRedeemPoints: 500,
  maxRedeemPercent: 10,
  welcomeBonusPoints: 100,
  silverThreshold: 1000,
  goldThreshold: 5000,
  silverMultiplier: 1.25,
  goldMultiplier: 1.5,
};

const rewardsWithDefaults = (stored?: Partial<IRewardSettings> | null): IRewardSettings => {
  const out: any = { ...DEFAULT_REWARD_SETTINGS };
  for (const key of Object.keys(DEFAULT_REWARD_SETTINGS)) {
    const v = (stored as any)?.[key];
    if (v !== undefined && v !== null) out[key] = v;
  }
  return out;
};

/** Older documents may still hold the previous referral fields: keep only the current ones. */
const referralWithDefaults = (stored?: Partial<IReferralRewardSettings> | null): IReferralRewardSettings => {
  const out: any = { ...DEFAULT_REFERRAL_SETTINGS };
  for (const key of Object.keys(DEFAULT_REFERRAL_SETTINGS)) {
    const v = (stored as any)?.[key];
    if (v !== undefined && v !== null) out[key] = v;
  }
  return out;
};
import { DEFAULT_FEE_RATE_SET, IFeeRates } from '../booking/booking.constants';
import { logger } from '../../../shared/logger';

/** Older settings documents may still store a VAT rate: it is never used or shown. */
/** Taxes are no longer charged: whatever is stored, NHIL and GETFund are 0. */
const feesWithoutVat = (fees: any): IFeeSettings => {
  const { vatRate: _vat, ...rest } = fees || {};
  return { ...DEFAULT_FEE_RATE_SET, ...rest, nhilRate: 0, getFundRate: 0 };
};

/** Settings change rarely; a short cache avoids a DB read on every booking. */
const CACHE_MS = 60 * 1000;
let cache: { value: IPlatformSettings; at: number } | null = null;

const loadSettings = async (): Promise<IPlatformSettings> => {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const doc = await PlatformSettings.findOneAndUpdate(
    { key: 'global' },
    { $setOnInsert: { key: 'global' } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  )
    .select('-changeLog')
    .lean();
  const value = doc as IPlatformSettings;
  value.referral = referralWithDefaults(value.referral);
  value.rewards = rewardsWithDefaults(value.rewards);
  cache = { value, at: Date.now() };
  return cache.value;
};

/** The fee rates in force now. Falls back to the defaults if the DB is unreachable. */
const getFeeRates = async (): Promise<IFeeRates> => {
  try {
    const { fees } = await loadSettings();
    return {
      nhilRate: 0,
      getFundRate: 0,
      platformFeeRate: fees?.platformFeeRate ?? DEFAULT_FEE_RATE_SET.platformFeeRate,
    };
  } catch (error: any) {
    logger.warn(`[Settings] Using default fee rates: ${error?.message || error}`);
    return { ...DEFAULT_FEE_RATE_SET };
  }
};

/** Withdrawal limits and fees in force now (defaults if the DB is unreachable). */
const getPayoutSettings = async (): Promise<IPayoutSettings> => {
  try {
    const { payouts } = await loadSettings();
    return { ...DEFAULT_PAYOUT_SETTINGS, ...(payouts || {}) };
  } catch {
    return { ...DEFAULT_PAYOUT_SETTINGS };
  }
};

/** The fee charged on a withdrawal of `amount` GH₵ (never more than the amount). */
const withdrawalFeeFor = (amount: number, payouts: IPayoutSettings) => {
  const fee = (payouts.withdrawalFeeFlat || 0) + (amount * (payouts.withdrawalFeeRate || 0)) / 100;
  return Math.min(amount, Math.round(fee * 100) / 100);
};

export type PaymentProvider = 'stripe' | 'paystack';

/**
 * Which payment providers customers can use right now: switched on in the
 * admin settings and set up on the server.
 */
const getPaymentGateways = async (): Promise<Record<PaymentProvider, boolean>> => {
  let payments: Partial<IPaymentSettings> = {};
  try {
    payments = (await loadSettings()).payments || {};
  } catch {
    // Settings unavailable: fall back to what the server has keys for.
  }
  return {
    stripe: payments.stripeEnabled !== false && Boolean(config.stripe.secret_key),
    paystack: payments.paystackEnabled !== false && isPaystackConfigured(),
  };
};

/** The provider to use for a payment, or a clear error when it isn't available. */
const resolvePaymentProvider = async (requested?: unknown): Promise<PaymentProvider> => {
  const gateways = await getPaymentGateways();
  if (requested === 'paystack' || requested === 'stripe') {
    if (!gateways[requested]) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        requested === 'paystack'
          ? 'Paystack payments are not available right now. Please pay by card.'
          : 'Card payments through Stripe are not available right now. Please use Paystack.',
      );
    }
    return requested;
  }
  if (gateways.stripe) return 'stripe';
  if (gateways.paystack) return 'paystack';
  throw new ApiError(StatusCodes.SERVICE_UNAVAILABLE, 'Online payments are not available right now.');
};

const getCheckoutCurrency = async (): Promise<CheckoutCurrency> => {
  try {
    const { payments } = await loadSettings();
    return payments?.checkoutCurrency || 'usd';
  } catch {
    return 'usd';
  }
};

const getReferralSettings = async (): Promise<IReferralRewardSettings> => {
  try {
    const { referral } = await loadSettings();
    return referralWithDefaults(referral);
  } catch {
    return { ...DEFAULT_REFERRAL_SETTINGS };
  }
};

/** Nutsumo Rewards terms in force now (defaults if the DB is unreachable). */
const getRewardSettings = async (): Promise<IRewardSettings> => {
  try {
    const { rewards } = await loadSettings();
    return rewardsWithDefaults(rewards);
  } catch {
    return { ...DEFAULT_REWARD_SETTINGS };
  }
};

/** What anyone may see: fee rates and what a referral is worth. */
const getPublicSettings = async () => {
  const settings = await loadSettings();
  const { referral } = settings;
  const fees = feesWithoutVat(settings.fees);
  const taxRate = fees.nhilRate + fees.getFundRate;
  return {
    fees: {
      ...fees,
      taxRate,
      totalDeductionRate: Number((taxRate + fees.platformFeeRate).toFixed(2)),
    },
    referral: {
      enabled: referral.enabled,
      referrerRewardPercent: referral.referrerRewardPercent,
      refereeRewardPercent: referral.refereeRewardPercent,
      maxCombinedPercent: referral.maxCombinedPercent,
      holdDays: referral.holdDays,
      requireVerification: referral.requireVerification,
      minimumJobAmount: referral.minimumJobAmount,
      minimumWithdrawal: referral.minimumWithdrawal,
      /** The platform fee the percentages apply to. */
      platformFeeRate: fees.platformFeeRate,
    },
    payouts: { ...DEFAULT_PAYOUT_SETTINGS, ...(settings.payouts || {}) },
    payments: {
      checkoutCurrency: settings.payments?.checkoutCurrency || 'usd',
      gateways: await getPaymentGateways(),
    },
    rewards: rewardsWithDefaults(settings.rewards),
    updatedAt: settings.updatedAt,
  };
};

const getAdminSettings = async () => {
  await loadSettings();
  const doc: any = await PlatformSettings.findOne({ key: 'global' })
    .populate('updatedBy', 'name email')
    .populate('changeLog.changedBy', 'name email')
    .lean();
  if (!doc) return doc;
  // Groups added later may be missing on older documents: fill in defaults.
  return {
    ...doc,
    fees: feesWithoutVat(doc.fees),
    referral: referralWithDefaults(doc.referral),
    payouts: { ...DEFAULT_PAYOUT_SETTINGS, ...(doc.payouts || {}) },
    payments: {
      checkoutCurrency: 'usd',
      stripeEnabled: true,
      paystackEnabled: true,
      ...(doc.payments || {}),
      // Whether the server has the keys, so the admin knows why a switch has no effect.
      stripeConfigured: Boolean(config.stripe.secret_key),
      paystackConfigured: isPaystackConfigured(),
    },
    rewards: rewardsWithDefaults(doc.rewards),
  };
};

const diff = (before: Record<string, any>, after: Record<string, any>) => {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(after)) {
    if (after[key] !== undefined && before?.[key] !== after[key]) {
      changes[key] = { from: before?.[key], to: after[key] };
    }
  }
  return changes;
};

const updateSettings = async (
  adminId: string,
  payload: {
    fees?: Partial<IFeeSettings>;
    referral?: Partial<IReferralRewardSettings>;
    payouts?: Partial<IPayoutSettings>;
    payments?: Partial<IPaymentSettings>;
    rewards?: Partial<IRewardSettings>;
  },
) => {
  const current = await loadSettings();
  // VAT is no longer part of the system: ignore it if an older client still sends it.
  if (payload.fees) delete (payload.fees as any).vatRate;
  const set: Record<string, unknown> = {};
  const changes: Record<string, unknown> = {};

  if (payload.fees) {
    // Taxes are fixed at 0; an old dashboard sending tax rates changes nothing.
    payload = { ...payload, fees: { ...payload.fees, nhilRate: 0, getFundRate: 0 } as any };
  }
  for (const group of ['fees', 'referral', 'payouts', 'payments', 'rewards'] as const) {
    const incoming = payload[group];
    if (!incoming) continue;
    const groupChanges = diff(current[group] as any, incoming as any);
    for (const key of Object.keys(groupChanges)) {
      set[`${group}.${key}`] = (incoming as any)[key];
      changes[`${group}.${key}`] = groupChanges[key];
    }
  }

  if (Object.keys(set).length === 0) return getAdminSettings();

  const merged = { ...current.fees, ...(payload.fees || {}) };
  const totalDeduction =
    merged.nhilRate + merged.getFundRate + merged.platformFeeRate;
  if (totalDeduction >= 100) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Taxes plus the platform fee must total less than 100%.');
  }
  const referral = { ...referralWithDefaults(current.referral), ...(payload.referral || {}) };
  if (referral.maxCombinedPercent > 20) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Combined referral rewards may not exceed 20% of the platform fee.');
  }
  if (referral.referrerRewardPercent + referral.refereeRewardPercent > referral.maxCombinedPercent) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `The referrer and new-user rewards together (${referral.referrerRewardPercent + referral.refereeRewardPercent}%) exceed the ${referral.maxCombinedPercent}% cap.`,
    );
  }
  const rewards = { ...rewardsWithDefaults(current.rewards), ...(payload.rewards || {}) };
  if (rewards.goldThreshold <= rewards.silverThreshold) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'The Gold tier must need more lifetime points than Silver.');
  }
  if (rewards.goldMultiplier < rewards.silverMultiplier) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'The Gold multiplier must be at least the Silver multiplier.');
  }
  const payouts = { ...DEFAULT_PAYOUT_SETTINGS, ...(current.payouts || {}), ...(payload.payouts || {}) };
  if (payouts.maximumWithdrawal > 0 && payouts.maximumWithdrawal < payouts.minimumWithdrawal) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'The maximum withdrawal must be at least the minimum withdrawal.');
  }
  if (payouts.withdrawalFeeFlat >= payouts.minimumWithdrawal && payouts.minimumWithdrawal > 0) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'The fixed withdrawal fee must be lower than the minimum withdrawal.');
  }

  await PlatformSettings.updateOne(
    { key: 'global' },
    {
      $set: { ...set, updatedBy: new Types.ObjectId(adminId) },
      $push: {
        changeLog: {
          $each: [{ changedBy: new Types.ObjectId(adminId), changedAt: new Date(), changes }],
          $position: 0,
          $slice: 50,
        },
      },
    },
  );
  cache = null;
  logger.info(`[Settings] Updated by ${adminId}: ${JSON.stringify(changes)}`);
  return getAdminSettings();
};

export const SettingsServices = {
  getFeeRates,
  getRewardSettings,
  getPayoutSettings,
  withdrawalFeeFor,
  getCheckoutCurrency,
  getPaymentGateways,
  resolvePaymentProvider,
  getReferralSettings,
  getPublicSettings,
  getAdminSettings,
  updateSettings,
};
