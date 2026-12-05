import { Types } from 'mongoose';
import { StatusCodes } from 'http-status-codes';
import ApiError from '../../../errors/ApiError';
import { PlatformSettings } from './settings.model';
import {
  CheckoutCurrency,
  IFeeSettings,
  IPaymentSettings,
  IPayoutSettings,
  IPlatformSettings,
  IReferralRewardSettings,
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
  cache = { value, at: Date.now() };
  return cache.value;
};

/** The fee rates in force now. Falls back to the defaults if the DB is unreachable. */
const getFeeRates = async (): Promise<IFeeRates> => {
  try {
    const { fees } = await loadSettings();
    return {
      vatRate: fees?.vatRate ?? DEFAULT_FEE_RATE_SET.vatRate,
      nhilRate: fees?.nhilRate ?? DEFAULT_FEE_RATE_SET.nhilRate,
      getFundRate: fees?.getFundRate ?? DEFAULT_FEE_RATE_SET.getFundRate,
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

/** What anyone may see: fee rates and what a referral is worth. */
const getPublicSettings = async () => {
  const settings = await loadSettings();
  const { fees, referral } = settings;
  const taxRate = fees.vatRate + fees.nhilRate + fees.getFundRate;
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
    payments: { checkoutCurrency: settings.payments?.checkoutCurrency || 'usd' },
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
    referral: referralWithDefaults(doc.referral),
    payouts: { ...DEFAULT_PAYOUT_SETTINGS, ...(doc.payouts || {}) },
    payments: { checkoutCurrency: 'usd', ...(doc.payments || {}) },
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
  },
) => {
  const current = await loadSettings();
  const set: Record<string, unknown> = {};
  const changes: Record<string, unknown> = {};

  for (const group of ['fees', 'referral', 'payouts', 'payments'] as const) {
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
    merged.vatRate + merged.nhilRate + merged.getFundRate + merged.platformFeeRate;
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
  getPayoutSettings,
  withdrawalFeeFor,
  getCheckoutCurrency,
  getReferralSettings,
  getPublicSettings,
  getAdminSettings,
  updateSettings,
};
