import { Model, Types } from 'mongoose';

/** Percentages (0–100) applied to a booking's job amount. */
export interface IFeeSettings {
  vatRate: number;
  nhilRate: number;
  getFundRate: number;
  platformFeeRate: number;
}

/**
 * Universal referral programme. Both rewards are a share of Nutsumo's platform
 * fee on the referred user's first qualifying job, never of the job value.
 */
export interface IReferralRewardSettings {
  /** Master switch: when off, referrals are still tracked but earn nothing. */
  enabled: boolean;
  /** % of the platform fee paid to the person who shared the link. */
  referrerRewardPercent: number;
  /** % of the platform fee paid to the new user. */
  refereeRewardPercent: number;
  /** Both rewards together may never exceed this % of the platform fee. */
  maxCombinedPercent: number;
  /** Days a reward stays pending (refund / dispute window) before it can be withdrawn. */
  holdDays: number;
  /** Rewards without fraud signals become available on their own; flagged ones wait for an admin. */
  autoApprove: boolean;
  /** The referred user must be verified (email; identity for professionals). */
  requireVerification: boolean;
  /** Smallest job (GH₵) that counts as a qualifying transaction. */
  minimumJobAmount: number;
  /** Smallest referral withdrawal (GH₵). */
  minimumWithdrawal: number;
  /** Rewarded referrals per referrer per month before the rest go to review. 0 = no limit. */
  monthlyReferralLimit: number;
}

/** Professional withdrawals (GH₵ amounts, percentages 0–100). */
export interface IPayoutSettings {
  minimumWithdrawal: number;
  /** 0 = no maximum. */
  maximumWithdrawal: number;
  /** Fixed GH₵ fee charged on each withdrawal. */
  withdrawalFeeFlat: number;
  /** Percentage of the withdrawn amount charged as a fee. */
  withdrawalFeeRate: number;
}

export type CheckoutCurrency = 'usd' | 'ghs';

/** How customers are charged at checkout. */
export interface IPaymentSettings {
  /** Currency sent to Stripe for escrow payments (amounts are not converted). */
  checkoutCurrency: CheckoutCurrency;
}

export interface IPlatformSettings {
  key: 'global';
  fees: IFeeSettings;
  referral: IReferralRewardSettings;
  payouts: IPayoutSettings;
  payments: IPaymentSettings;
  updatedBy?: Types.ObjectId | null;
  changeLog?: Array<{
    changedBy?: Types.ObjectId | null;
    changedAt: Date;
    changes: Record<string, unknown>;
  }>;
  createdAt?: Date;
  updatedAt?: Date;
}

export type PlatformSettingsModel = Model<IPlatformSettings>;
