import { Model, Schema, Types, model } from 'mongoose';

/*
 * Nutsumo Rewards: the customer loyalty programme.
 *
 * RewardAccount holds one customer's balance. RewardTransaction is the ledger:
 * every change to a balance is written there with its reason, so the balance
 * can always be explained.
 */

export const REWARD_TX_TYPES = {
  /** Points for a completed, paid booking. */
  EARN: 'EARN',
  /** Welcome points or other promotional points. */
  BONUS: 'BONUS',
  /** Points spent as a discount at checkout. */
  REDEEM: 'REDEEM',
  /** Spent points given back (checkout changed, or booking refunded). */
  RELEASE: 'RELEASE',
  /** Earned points taken back because the booking was refunded. */
  REVERSE: 'REVERSE',
  /** Manual change by an admin. */
  ADJUST: 'ADJUST',
} as const;
export type RewardTxType = (typeof REWARD_TX_TYPES)[keyof typeof REWARD_TX_TYPES];

export const REWARD_TIERS = ['BRONZE', 'SILVER', 'GOLD'] as const;
export type RewardTier = (typeof REWARD_TIERS)[number];

export interface IRewardAccount {
  user: Types.ObjectId;
  /** Spendable points. */
  points: number;
  /** Points ever earned (bookings and bonuses, minus reversals). Sets the tier. */
  lifetimePoints: number;
  /** Points ever spent at checkout. */
  redeemedPoints: number;
  welcomeGranted: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface IRewardTransaction {
  user: Types.ObjectId;
  type: RewardTxType;
  /** Signed: positive adds to the balance, negative takes from it. */
  points: number;
  balanceAfter: number;
  booking?: Types.ObjectId | null;
  description: string;
  createdBy?: Types.ObjectId | null;
  createdAt?: Date;
}

const rewardAccountSchema = new Schema<IRewardAccount>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    points: { type: Number, default: 0, min: 0 },
    lifetimePoints: { type: Number, default: 0, min: 0 },
    redeemedPoints: { type: Number, default: 0, min: 0 },
    welcomeGranted: { type: Boolean, default: false },
  },
  { timestamps: true },
);
rewardAccountSchema.index({ lifetimePoints: -1 });

const rewardTransactionSchema = new Schema<IRewardTransaction>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    type: { type: String, enum: Object.values(REWARD_TX_TYPES), required: true },
    points: { type: Number, required: true },
    balanceAfter: { type: Number, required: true },
    booking: { type: Schema.Types.ObjectId, ref: 'Booking', default: null },
    description: { type: String, required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
rewardTransactionSchema.index({ user: 1, createdAt: -1 });
rewardTransactionSchema.index({ booking: 1, type: 1 });

export const RewardAccount: Model<IRewardAccount> = model<IRewardAccount>('RewardAccount', rewardAccountSchema);
export const RewardTransaction: Model<IRewardTransaction> = model<IRewardTransaction>(
  'RewardTransaction',
  rewardTransactionSchema,
);
