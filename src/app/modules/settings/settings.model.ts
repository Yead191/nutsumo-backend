import { Schema, model } from 'mongoose';
import { IPlatformSettings, PlatformSettingsModel } from './settings.interface';
import { DEFAULT_FEE_RATES } from '../booking/booking.constants';

const percent = (defaultValue: number) => ({
  type: Number,
  default: defaultValue,
  min: 0,
  max: 100,
});

const feeSchema = new Schema(
  {
    nhilRate: percent(DEFAULT_FEE_RATES.NHIL),
    getFundRate: percent(DEFAULT_FEE_RATES.GET_FUND_LEVY),
    platformFeeRate: percent(DEFAULT_FEE_RATES.PLATFORM),
  },
  { _id: false },
);

const referralSchema = new Schema(
  {
    enabled: { type: Boolean, default: true },
    // Agreed with the client: 10% + 10% of the 2.5% platform fee, 20% at most combined.
    referrerRewardPercent: percent(10),
    refereeRewardPercent: percent(10),
    maxCombinedPercent: percent(20),
    holdDays: { type: Number, default: 7, min: 0, max: 365 },
    autoApprove: { type: Boolean, default: true },
    requireVerification: { type: Boolean, default: true },
    minimumJobAmount: { type: Number, default: 0, min: 0 },
    minimumWithdrawal: { type: Number, default: 20, min: 0 },
    monthlyReferralLimit: { type: Number, default: 0, min: 0 },
  },
  { _id: false },
);

const money = (defaultValue: number) => ({ type: Number, default: defaultValue, min: 0 });

const payoutSchema = new Schema(
  {
    minimumWithdrawal: money(10),
    maximumWithdrawal: money(0),
    withdrawalFeeFlat: money(0),
    withdrawalFeeRate: percent(0),
  },
  { _id: false },
);

const paymentSchema = new Schema(
  {
    // Kept at 'usd' so existing Stripe accounts keep working; switch to 'ghs'
    // once the Stripe account can charge in Ghana cedis.
    checkoutCurrency: { type: String, enum: ['usd', 'ghs'], default: 'usd' },
    stripeEnabled: { type: Boolean, default: true },
    // Only takes effect once PAYSTACK_SECRET_KEY is set on the server.
    paystackEnabled: { type: Boolean, default: true },
  },
  { _id: false },
);

const rewardSchema = new Schema(
  {
    enabled: { type: Boolean, default: true },
    pointsPerCedi: { type: Number, default: 1, min: 0, max: 100 },
    pointValue: { type: Number, default: 0.01, min: 0, max: 100 },
    minRedeemPoints: { type: Number, default: 500, min: 0 },
    maxRedeemPercent: percent(10),
    welcomeBonusPoints: { type: Number, default: 100, min: 0 },
    silverThreshold: { type: Number, default: 1000, min: 0 },
    goldThreshold: { type: Number, default: 5000, min: 0 },
    silverMultiplier: { type: Number, default: 1.25, min: 1, max: 10 },
    goldMultiplier: { type: Number, default: 1.5, min: 1, max: 10 },
  },
  { _id: false },
);

const changeLogSchema = new Schema(
  {
    changedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    changedAt: { type: Date, default: Date.now },
    changes: { type: Schema.Types.Mixed, default: {} },
  },
  { _id: false },
);

const platformSettingsSchema = new Schema<IPlatformSettings, PlatformSettingsModel>(
  {
    key: { type: String, enum: ['global'], default: 'global', unique: true },
    fees: { type: feeSchema, default: () => ({}) },
    referral: { type: referralSchema, default: () => ({}) },
    payouts: { type: payoutSchema, default: () => ({}) },
    payments: { type: paymentSchema, default: () => ({}) },
    rewards: { type: rewardSchema, default: () => ({}) },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    // Last 50 edits, newest first: who changed which financial rule and when.
    changeLog: { type: [changeLogSchema], default: [] },
  },
  { timestamps: true },
);

export const PlatformSettings = model<IPlatformSettings, PlatformSettingsModel>(
  'PlatformSettings',
  platformSettingsSchema,
);
