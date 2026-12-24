import { Model, Types } from 'mongoose';

export type BookingStatus =
  | 'AWAITING_PAYMENT'
  | 'CONFIRMED'
  | 'IN_PROGRESS'
  | 'DELIVERED'
  | 'REVISION_REQUESTED'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'DISPUTED';

export type BookingPaymentStatus =
  | 'UNPAID'
  | 'ESCROW_HELD'
  | 'PAID'
  | 'REFUNDED';

export type BookingPayoutStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'RELEASED'
  | 'REJECTED';

export type TrackingStatus = 'IDLE' | 'EN_ROUTE' | 'ARRIVED' | 'ENDED';

export interface ITrackingPoint {
  lat: number;
  lng: number;
  accuracy?: number | null; // metres
  heading?: number | null; // degrees
  speed?: number | null; // m/s
  updatedAt: Date;
}

/**
 * Live location for on-site jobs. Only the latest point is kept, and only
 * while the professional is travelling; it is cleared when the trip ends.
 */
export interface IBookingTracking {
  status: TrackingStatus;
  startedAt?: Date | null;
  arrivedAt?: Date | null;
  endedAt?: Date | null;
  lastLocation?: ITrackingPoint | null;
  destination?: { lat: number; lng: number; source: 'JOB' | 'CUSTOMER' } | null;
  distanceKm?: number | null;
  etaMinutes?: number | null;
  arrivingSoonNotified?: boolean;
}

export type DisputeDecision = 'RELEASE_TO_ARTISAN' | 'REFUND_CUSTOMER' | 'RESUME_WORK';

export interface IDisputeResolution {
  decision: DisputeDecision;
  notes?: string;
  refundAmount?: number;
  refundReference?: string;
  resolvedBy?: Types.ObjectId | null;
  resolvedAt?: Date | null;
}

export interface IBooking {
  bookingNumber: string;
  job: Types.ObjectId;
  quotation: Types.ObjectId;
  customer: Types.ObjectId;
  artisan: Types.ObjectId;

  totalAmount: number;
  rateType: 'HOURLY' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'FIXED';

  // Statutory Levies & Platform Fee Breakdown
  vatRate: number;            // Legacy: always 0, VAT is no longer charged
  vatAmount: number;          // e.g. 15.00
  nhilRate: number;           // 2.5% (National Health Insurance Levy)
  nhilAmount: number;         // e.g. 2.50
  getFundLevyRate: number;    // 2.5% (Ghana Education Trust Fund Levy)
  getFundLevyAmount: number;  // e.g. 2.50
  statutoryLevyRate?: number;       // NHIL + GETFund (taxes only)
  statutoryLevyAmount?: number;
  platformServiceFeeRate: number;   // 2.5% Nutsumo platform fee
  platformServiceFeeAmount: number;

  // Referral discount (paid by Nutsumo; the professional's payout is unchanged)
  discountAmount?: number;
  amountPayable?: number | null;    // what the customer is charged = totalAmount - discountAmount
  referralReward?: Types.ObjectId | null;
  // Nutsumo Rewards: points spent on this booking (discount = rewardDiscount, paid by Nutsumo)
  rewardPointsRedeemed?: number;
  rewardDiscount?: number;
  // Points the customer earned when this booking was completed and paid out
  rewardPointsEarned?: number;

  // Total withheld (statutory + platform fee) and artisan payout
  platformCommissionRate: number; // 22.5%
  platformFee: number;            // statutory + platform fee
  artisanPayoutAmount: number;    // 77.5% net credited to the artisan balance

  status: BookingStatus;
  paymentStatus: BookingPaymentStatus;
  payoutStatus: BookingPayoutStatus;

  // Stripe Payment Details
  stripeSessionId?: string;
  stripePaymentIntentId?: string;
  paymentProvider?: 'stripe' | 'paystack';
  paystackReference?: string | null;
  paidAt?: Date | null;

  // Milestones
  startDate?: Date | null;
  deliveredAt?: Date | null;
  customerConfirmedAt?: Date | null;
  completionDate?: Date | null;

  // Delivery details from Artisan
  deliveryNotes?: string;
  deliveryProof?: string[];

  // Revision details from Customer
  revisionNotes?: string;
  revisionCount?: number;

  // Dispute details
  disputeReason?: string;
  disputedBy?: Types.ObjectId | null;
  disputedAt?: Date | null;
  disputeStatus?: 'NONE' | 'OPEN' | 'RESOLVED';
  statusBeforeDispute?: BookingStatus | null;
  disputeResolution?: IDisputeResolution | null;

  // Dedicated Review ref
  review?: Types.ObjectId | null;

  // Customer Feedback & Review (legacy/cache fields)
  customerRating?: number;
  customerFeedback?: string;

  // Cancellation details
  cancelledAt?: Date | null;
  cancelledBy?: Types.ObjectId | null;
  cancellationReason?: string;
  refundId?: string | null;
  refundAmount?: number;

  // Payout Details
  payoutApprovedAt?: Date | null;
  payoutApprovedBy?: Types.ObjectId | null;
  payoutReleasedAt?: Date | null;
  payoutReleasedBy?: Types.ObjectId | null;
  payoutTransferId?: string | null;
  payoutMethod?: string;
  payoutNotes?: string;

  notes?: string;

  // Recurring plans: which plan and which visit this booking is.
  recurringPlan?: Types.ObjectId | null;
  occurrenceNumber?: number | null;
  scheduledFor?: Date | null;
  /** How the escrow was funded: CHECKOUT (customer paid) or AUTO (saved card). */
  paymentSource?: 'CHECKOUT' | 'AUTO';

  tracking?: IBookingTracking;

  createdAt: Date;
  updatedAt: Date;
}

export type BookingModel = Model<IBooking>;
