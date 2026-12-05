import { Schema, Types, model } from 'mongoose';

/* ------------------------------------------------------------------ */
/* Referral: one row per referred user                                 */
/* ------------------------------------------------------------------ */

/**
 *  REGISTERED  joined through a link; nothing earned yet
 *  QUALIFIED   first qualifying job completed, paid through escrow and released
 *  REJECTED    an admin rejected it (fraud, duplicate account, …)
 */
export const REFERRAL_STATUSES = ['REGISTERED', 'QUALIFIED', 'REJECTED'] as const;
export type ReferralStatus = (typeof REFERRAL_STATUSES)[number];

/** Signals that send a reward to manual review instead of paying it automatically. */
export const REFERRAL_FLAGS = [
  'SAME_DEVICE_AS_REFERRER',
  'SAME_IP_AS_REFERRER',
  'SAME_PHONE_AS_REFERRER',
  'DEVICE_SHARED_WITH_OTHER_ACCOUNTS',
  'JOB_WITH_REFERRER',
  'MONTHLY_LIMIT_REACHED',
] as const;
export type ReferralFlag = (typeof REFERRAL_FLAGS)[number];

export interface IReferral {
  _id?: Types.ObjectId;
  referrer: Types.ObjectId;
  referredUser: Types.ObjectId;
  referrerRole: 'USER' | 'ARTISAN';
  referredRole: 'USER' | 'ARTISAN';
  status: ReferralStatus;
  flags: ReferralFlag[];
  signupIp?: string;
  signupDeviceId?: string;
  qualifiedAt?: Date | null;
  qualifyingBooking?: Types.ObjectId | null;
  /** Nutsumo's platform fee on the qualifying job (the base for both rewards). */
  platformFeeAmount?: number;
  rejectedAt?: Date | null;
  rejectionReason?: string;
  updatedBy?: Types.ObjectId | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const referralSchema = new Schema<IReferral>(
  {
    referrer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    referredUser: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    referrerRole: { type: String, enum: ['USER', 'ARTISAN'], required: true },
    referredRole: { type: String, enum: ['USER', 'ARTISAN'], required: true },
    status: { type: String, enum: REFERRAL_STATUSES, default: 'REGISTERED', index: true },
    flags: { type: [String], enum: REFERRAL_FLAGS, default: [] },
    signupIp: { type: String, default: '' },
    signupDeviceId: { type: String, default: '' },
    qualifiedAt: { type: Date, default: null },
    qualifyingBooking: { type: Schema.Types.ObjectId, ref: 'Booking', default: null },
    platformFeeAmount: { type: Number, default: 0, min: 0 },
    rejectedAt: { type: Date, default: null },
    rejectionReason: { type: String, default: '', trim: true, maxlength: 500 },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);
referralSchema.index({ referrer: 1, status: 1, qualifiedAt: -1 });
referralSchema.index({ createdAt: -1 });

export const Referral = model<IReferral>('Referral', referralSchema);

/* ------------------------------------------------------------------ */
/* ReferralEarning: one row per reward credited to someone             */
/* ------------------------------------------------------------------ */

/**
 *  REFERRER_REWARD  the referrer's share of the platform fee
 *  WELCOME_REWARD   the new user's share of the platform fee
 *  MILESTONE_BONUS  reached N successful referrals (campaign)
 *  CAMPAIGN_BONUS   bonus per successful referral during a promotion (campaign)
 */
export const EARNING_KINDS = ['REFERRER_REWARD', 'WELCOME_REWARD', 'MILESTONE_BONUS', 'CAMPAIGN_BONUS'] as const;
export type EarningKind = (typeof EARNING_KINDS)[number];

/**
 *  PENDING       waiting out the hold period (refund / dispute window)
 *  UNDER_REVIEW  flagged; an admin must approve it
 *  AVAILABLE     can be withdrawn
 *  REJECTED      an admin rejected it before it was paid out
 *  REVERSED      taken back after it was available (fraud or refund)
 */
export const EARNING_STATUSES = ['PENDING', 'UNDER_REVIEW', 'AVAILABLE', 'REJECTED', 'REVERSED'] as const;
export type EarningStatus = (typeof EARNING_STATUSES)[number];

export interface IReferralEarning {
  _id?: Types.ObjectId;
  user: Types.ObjectId;
  kind: EarningKind;
  amount: number;
  /** % of the platform fee (fee-share rewards only). */
  percent?: number | null;
  platformFeeAmount?: number | null;
  referral?: Types.ObjectId | null;
  booking?: Types.ObjectId | null;
  campaign?: Types.ObjectId | null;
  status: EarningStatus;
  flags: ReferralFlag[];
  availableAt?: Date | null;
  releasedAt?: Date | null;
  reviewNote?: string;
  reviewedBy?: Types.ObjectId | null;
  reviewedAt?: Date | null;
  /** Unique per reward so a retry never pays twice. */
  idempotencyKey: string;
  description?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

const earningSchema = new Schema<IReferralEarning>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    kind: { type: String, enum: EARNING_KINDS, required: true },
    amount: { type: Number, required: true, min: 0 },
    percent: { type: Number, default: null },
    platformFeeAmount: { type: Number, default: null },
    referral: { type: Schema.Types.ObjectId, ref: 'Referral', default: null, index: true },
    booking: { type: Schema.Types.ObjectId, ref: 'Booking', default: null, index: true },
    campaign: { type: Schema.Types.ObjectId, ref: 'ReferralCampaign', default: null },
    status: { type: String, enum: EARNING_STATUSES, default: 'PENDING', index: true },
    flags: { type: [String], enum: REFERRAL_FLAGS, default: [] },
    availableAt: { type: Date, default: null },
    releasedAt: { type: Date, default: null },
    reviewNote: { type: String, default: '', trim: true, maxlength: 500 },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedAt: { type: Date, default: null },
    idempotencyKey: { type: String, required: true, unique: true },
    description: { type: String, default: '' },
  },
  { timestamps: true },
);
earningSchema.index({ status: 1, availableAt: 1 });
earningSchema.index({ user: 1, createdAt: -1 });

export const ReferralEarning = model<IReferralEarning>('ReferralEarning', earningSchema);

/* ------------------------------------------------------------------ */
/* ReferralWallet: running balances, kept separate from the pro wallet */
/* ------------------------------------------------------------------ */

export interface IReferralWallet {
  user: Types.ObjectId;
  /** In the hold period or under review. */
  pending: number;
  /** Can be withdrawn. Negative when a reward was reversed after it was withdrawn. */
  available: number;
  lifetimeEarned: number;
  withdrawn: number;
  reversed: number;
}

const walletSchema = new Schema<IReferralWallet>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    pending: { type: Number, default: 0 },
    available: { type: Number, default: 0 },
    lifetimeEarned: { type: Number, default: 0 },
    withdrawn: { type: Number, default: 0 },
    reversed: { type: Number, default: 0 },
  },
  { timestamps: true },
);

export const ReferralWallet = model<IReferralWallet>('ReferralWallet', walletSchema);

/* ------------------------------------------------------------------ */
/* ReferralTransaction: the wallet's history                           */
/* ------------------------------------------------------------------ */

export const REFERRAL_TX_TYPES = [
  'REWARD_PENDING', // reward created (pending balance)
  'REWARD_AVAILABLE', // moved to the available balance
  'REWARD_REJECTED',
  'REWARD_REVERSED',
  'WITHDRAWAL',
  'WITHDRAWAL_RETURNED',
] as const;
export type ReferralTxType = (typeof REFERRAL_TX_TYPES)[number];

export interface IReferralTransaction {
  user: Types.ObjectId;
  type: ReferralTxType;
  /** Signed change to the available balance (0 for pending-only movements). */
  amount: number;
  balanceAfter: number;
  earning?: Types.ObjectId | null;
  withdrawal?: Types.ObjectId | null;
  note?: string;
  createdAt?: Date;
}

const txSchema = new Schema<IReferralTransaction>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    type: { type: String, enum: REFERRAL_TX_TYPES, required: true },
    amount: { type: Number, required: true },
    balanceAfter: { type: Number, required: true },
    earning: { type: Schema.Types.ObjectId, ref: 'ReferralEarning', default: null },
    withdrawal: { type: Schema.Types.ObjectId, ref: 'ReferralWithdrawal', default: null },
    note: { type: String, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
txSchema.index({ user: 1, createdAt: -1 });

export const ReferralTransaction = model<IReferralTransaction>('ReferralTransaction', txSchema);

/* ------------------------------------------------------------------ */
/* ReferralWithdrawal                                                   */
/* ------------------------------------------------------------------ */

export const REFERRAL_WITHDRAWAL_METHODS = ['MOMO', 'BANK', 'NUTSUMO_BALANCE'] as const;
export type ReferralWithdrawalMethod = (typeof REFERRAL_WITHDRAWAL_METHODS)[number];
export const REFERRAL_WITHDRAWAL_STATUSES = ['REQUESTED', 'PAID', 'REJECTED'] as const;
export type ReferralWithdrawalStatus = (typeof REFERRAL_WITHDRAWAL_STATUSES)[number];

export interface IReferralWithdrawal {
  _id?: Types.ObjectId;
  user: Types.ObjectId;
  amount: number;
  method: ReferralWithdrawalMethod;
  destination?: {
    accountName?: string;
    bankName?: string;
    accountNumber?: string;
    momoNetwork?: 'MTN' | 'VODAFONE' | 'AIRTELTIGO';
    momoNumber?: string;
  };
  status: ReferralWithdrawalStatus;
  reference?: string;
  note?: string;
  processedBy?: Types.ObjectId | null;
  processedAt?: Date | null;
  createdAt?: Date;
}

const withdrawalSchema = new Schema<IReferralWithdrawal>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    amount: { type: Number, required: true, min: 0 },
    method: { type: String, enum: REFERRAL_WITHDRAWAL_METHODS, required: true },
    destination: {
      accountName: { type: String, trim: true },
      bankName: { type: String, trim: true },
      accountNumber: { type: String, trim: true },
      momoNetwork: { type: String, enum: ['MTN', 'VODAFONE', 'AIRTELTIGO'] },
      momoNumber: { type: String, trim: true },
    },
    status: { type: String, enum: REFERRAL_WITHDRAWAL_STATUSES, default: 'REQUESTED', index: true },
    reference: { type: String, default: '', trim: true },
    note: { type: String, default: '', trim: true, maxlength: 500 },
    processedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    processedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export const ReferralWithdrawal = model<IReferralWithdrawal>('ReferralWithdrawal', withdrawalSchema);

/* ------------------------------------------------------------------ */
/* ReferralCampaign: milestones and promotions set by admins            */
/* ------------------------------------------------------------------ */

/**
 *  MILESTONE  one bonus when a user reaches `threshold` successful referrals
 *             (counted inside the campaign dates, when set)
 *  PROMOTION  a bonus for every successful referral during the campaign dates
 */
export const CAMPAIGN_TYPES = ['MILESTONE', 'PROMOTION'] as const;
export type CampaignType = (typeof CAMPAIGN_TYPES)[number];

export interface IReferralCampaign {
  _id?: Types.ObjectId;
  title: string;
  description?: string;
  type: CampaignType;
  threshold?: number;
  bonusAmount: number;
  audience: 'ALL' | 'USER' | 'ARTISAN';
  startsAt?: Date | null;
  endsAt?: Date | null;
  active: boolean;
  createdBy?: Types.ObjectId | null;
  createdAt?: Date;
}

const campaignSchema = new Schema<IReferralCampaign>(
  {
    title: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, default: '', trim: true, maxlength: 500 },
    type: { type: String, enum: CAMPAIGN_TYPES, required: true },
    threshold: { type: Number, default: 0, min: 0 },
    bonusAmount: { type: Number, required: true, min: 0 },
    audience: { type: String, enum: ['ALL', 'USER', 'ARTISAN'], default: 'ALL' },
    startsAt: { type: Date, default: null },
    endsAt: { type: Date, default: null },
    active: { type: Boolean, default: true, index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

export const ReferralCampaign = model<IReferralCampaign>('ReferralCampaign', campaignSchema);

/* ------------------------------------------------------------------ */
/* ReferralInvite: each time someone shares their link                  */
/* ------------------------------------------------------------------ */

export const INVITE_CHANNELS = ['WHATSAPP', 'SMS', 'FACEBOOK', 'X', 'TELEGRAM', 'EMAIL', 'COPY', 'SHARE', 'OTHER'] as const;
export type InviteChannel = (typeof INVITE_CHANNELS)[number];

const inviteSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    channel: { type: String, enum: INVITE_CHANNELS, default: 'OTHER' },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export const ReferralInvite = model('ReferralInvite', inviteSchema);
