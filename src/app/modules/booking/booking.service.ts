import mongoose, { Types } from 'mongoose';
import { StatusCodes } from 'http-status-codes';
import ApiError from '../../../errors/ApiError';
import { Booking } from './booking.model';
import {
  BOOKING_STATUSES,
  BOOKING_PAYMENT_STATUSES,
  BOOKING_PAYOUT_STATUSES,
  BOOKING_SEARCHABLE_FIELDS,
} from './booking.constants';
import { USER_ROLES } from '../../../enums/user';
import QueryBuilder from '../../builder/QueryBuilder';
import { Job } from '../job/job.model';
import { JOB_STATUSES } from '../job/job.constants';
import { User } from '../user/user.model';
import { ArtisanProfile } from '../artisanProfile/artisanProfile.model';
import { Transaction } from '../transaction/transaction.model';
import {
  TRANSACTION_CATEGORY,
  TRANSACTION_STATUS,
  TRANSACTION_TYPE,
} from '../../../enums/transaction';
import { NotificationServices } from '../notification/notification.service';
import { emailHelper } from '../../../helpers/emailHelper';
import { emailTemplate } from '../../../shared/emailTemplate';
import { kafkaProducer } from '../../../tools/kafka/kafka-producers/kafka.producer';
import { logger } from '../../../shared/logger';
import stripe from '../../../config/stripe';
import config from '../../../config';
import { handleBookingPayment } from '../../../handlers/handleBookingPayment';
import { Review } from '../review/review.model';
import { recalculateArtisanRating } from '../review/review.service';
import { WalletServices } from '../wallet/wallet.service';
import { stripContactDetails } from '../../../shared/contactPrivacy';
import { TrackingServices } from './booking.tracking';
import { ReferralRewardServices } from '../referral/referralReward.service';
import {
  ReviewCriteriaInput,
  criteriaFields,
  overallRating,
} from '../review/review.constants';
import { DisputeDecision } from './booking.interface';
import { SettingsServices } from '../settings/settings.service';
import { RewardServices } from '../reward/reward.service';
import { RecurringPayments } from '../recurring/recurring.payment';
import { PaystackServices } from '../payment/paystack.service';
import { paystack, toPesewas } from '../../../helpers/paystack';

const money = (value: number) => Number((Number(value) || 0).toFixed(2));

/** What the customer is charged: the job amount minus any discount (Nutsumo Rewards points). */
export const payableAmount = (booking: {
  totalAmount: number;
  amountPayable?: number | null;
  discountAmount?: number | null;
}) =>
  typeof booking.amountPayable === 'number'
    ? booking.amountPayable
    : money(booking.totalAmount - (booking.discountAmount || 0));

/** Live GPS points are only served by the /tracking endpoint. */
const hideTrackingPoint = (booking: any) => {
  if (booking?.tracking) {
    delete booking.tracking.lastLocation;
    delete booking.tracking.arrivingSoonNotified;
  }
};

/**
 * 1. CREATE STRIPE CHECKOUT SESSION (CUSTOMER)
 */
const createBookingCheckoutSession = async (
  bookingId: string,
  customerId: string,
  options: { redeemPoints?: boolean; provider?: unknown } = {},
) => {
  const provider = await SettingsServices.resolvePaymentProvider(options.provider);
  const booking = await Booking.findById(bookingId).populate([
    { path: 'customer', select: 'name email phone' },
    { path: 'artisan', select: 'name email phone' },
    { path: 'job', select: 'title location budget' },
  ]);

  if (!booking) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Booking not found');
  }

  if (booking.customer?._id?.toString() !== customerId) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      'You are not authorized to pay for this booking',
    );
  }

  if (
    booking.paymentStatus === BOOKING_PAYMENT_STATUSES.ESCROW_HELD ||
    booking.paymentStatus === BOOKING_PAYMENT_STATUSES.PAID
  ) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      'This booking is already paid and held in escrow',
    );
  }

  const customerUser = booking.customer as any;
  const artisanUser = booking.artisan as any;
  const jobDoc = booking.job as any;

  // Nutsumo Rewards: give back points an earlier checkout held, then spend
  // points on this one if the customer asked to.
  await RewardServices.applyToCheckout(booking as any, customerId, !!options.redeemPoints);

  const isRecurring =
    !!(booking as any).recurringPlan ||
    !!(await Job.exists({ _id: jobDoc?._id || booking.job, 'recurrence.frequency': { $exists: true } }));

  if (provider === 'paystack') {
    const started = await PaystackServices.startBookingCheckout(booking, customerUser, isRecurring);
    return {
      ...started,
      amountPayable: payableAmount(booking),
      rewardPointsRedeemed: booking.rewardPointsRedeemed || 0,
      rewardDiscount: booking.rewardDiscount || 0,
    };
  }

  const checkoutCurrency = await SettingsServices.getCheckoutCurrency();
  const line_items = [
    {
      price_data: {
        currency: checkoutCurrency,
        product_data: {
          name: `Booking #${booking.bookingNumber} - ${jobDoc?.title || 'Service'}`,
          description: `Escrow payment for ${artisanUser?.name || 'Artisan'}'s service on "${jobDoc?.title || 'Service'}"${
            booking.rewardDiscount ? ` (Nutsumo Rewards: ${booking.rewardPointsRedeemed} points, -${Number(booking.rewardDiscount).toFixed(2)})` : ''
          }`,
        },
        unit_amount: Math.round(payableAmount(booking) * 100),
      },
      quantity: 1,
    },
  ];

  const session = await stripe.checkout.sessions.create({
    payment_method_types: ['card'],
    line_items,
    mode: 'payment',
    success_url: `${config.frontend_url}/payment/success?bookingId=${booking._id}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.frontend_url}/payment/cancel?bookingId=${booking._id}`,
    ...(await RecurringPayments.checkoutCustomerParams(customerId, customerUser?.email, isRecurring)),
    metadata: {
      type: 'BOOKING_ESCROW_PAYMENT',
      bookingId: booking._id.toString(),
      jobId: booking.job?._id
        ? booking.job._id.toString()
        : String(booking.job),
      customerId: customerId.toString(),
      artisanId: booking.artisan?._id
        ? booking.artisan._id.toString()
        : String(booking.artisan),
      bookingNumber: booking.bookingNumber,
    },
  });

  if (!session.url) {
    throw new ApiError(
      StatusCodes.INTERNAL_SERVER_ERROR,
      'Failed to create Stripe checkout session',
    );
  }

  booking.stripeSessionId = session.id;
  booking.paymentProvider = 'stripe';
  await booking.save();

  return {
    provider: 'stripe' as const,
    checkoutUrl: session.url,
    sessionId: session.id,
    amountPayable: payableAmount(booking),
    rewardPointsRedeemed: booking.rewardPointsRedeemed || 0,
    rewardDiscount: booking.rewardDiscount || 0,
  };
};

/**
 * 2. VERIFY BOOKING PAYMENT (FALLBACK VERIFICATION)
 */
const verifyBookingPayment = async (sessionId: string, userId: string, reference?: string) => {
  if (reference) {
    // Paystack return (?reference=...): verify with Paystack, then return the booking.
    const result = await PaystackServices.verifyForUser(reference, userId);
    if (!result.bookingId) throw new ApiError(StatusCodes.BAD_REQUEST, 'This payment is not for a booking');
    return Booking.findById(result.bookingId).populate([
      { path: 'customer', select: 'name image' },
      { path: 'artisan', select: 'name image' },
      { path: 'job', select: 'title location budget status' },
    ]);
  }
  if (!sessionId) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Session ID is required');
  }

  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (!session) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Stripe session not found');
  }

  const bookingId = session.metadata?.bookingId;
  if (!bookingId) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      'Invalid session metadata for booking',
    );
  }

  const booking = await Booking.findById(bookingId);
  if (!booking) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Booking not found');
  }

  // If session is paid, process via handleBookingPayment if not yet processed
  if (
    session.payment_status === 'paid' &&
    booking.paymentStatus === BOOKING_PAYMENT_STATUSES.UNPAID
  ) {
    await handleBookingPayment(session);
  }

  return Booking.findById(bookingId).populate([
    { path: 'customer', select: 'name image' },
    { path: 'artisan', select: 'name image' },
    { path: 'job', select: 'title location budget status' },
  ]);
};

/**
 * 3. START WORK (ARTISAN)
 */
const startWork = async (bookingId: string, artisanId: string) => {
  const booking = await Booking.findById(bookingId);
  if (!booking) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Booking not found');
  }

  if (booking.artisan.toString() !== artisanId) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      'Only the assigned artisan can start work on this booking',
    );
  }

  if (booking.paymentStatus !== BOOKING_PAYMENT_STATUSES.ESCROW_HELD) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Cannot start work. Escrow payment status is ${booking.paymentStatus}. Customer must fund escrow first.`,
    );
  }

  if (booking.status !== BOOKING_STATUSES.CONFIRMED) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Cannot start work. Current booking status is ${booking.status}.`,
    );
  }

  booking.status = BOOKING_STATUSES.IN_PROGRESS;
  booking.startDate = new Date();
  await booking.save();

  // The professional is on site now: close any live-location trip.
  await TrackingServices.closeTripOnWorkStart(bookingId);

  // Notify Customer
  await NotificationServices.createNotification({
    receiver: booking.customer,
    title: 'Work Started 🔨',
    message: `Artisan has started work on Booking #${booking.bookingNumber}.`,
    refId: booking._id,
    path: `/account/bookings/${booking._id}`,
    seen: false,
  });

  return booking;
};

/**
 * 4. DELIVER WORK (ARTISAN)
 */
const deliverBooking = async (
  bookingId: string,
  artisanId: string,
  payload: {
    deliveryNotes: string;
    deliveryProof?: string[] | string;
    workImages?: string[];
  },
) => {
  const booking = await Booking.findById(bookingId);
  if (!booking) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Booking not found');
  }

  if (booking.artisan.toString() !== artisanId) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      'Only the assigned artisan can deliver work for this booking',
    );
  }

  if (
    booking.paymentStatus !== BOOKING_PAYMENT_STATUSES.ESCROW_HELD &&
    booking.paymentStatus !== BOOKING_PAYMENT_STATUSES.PAID
  ) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      'Cannot deliver an unpaid booking. Customer payment is required.',
    );
  }

  if (
    booking.status !== BOOKING_STATUSES.CONFIRMED &&
    booking.status !== BOOKING_STATUSES.IN_PROGRESS &&
    booking.status !== BOOKING_STATUSES.REVISION_REQUESTED
  ) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Cannot deliver booking with current status: ${booking.status}`,
    );
  }

  const proofImages = Array.isArray(payload.deliveryProof)
    ? payload.deliveryProof
    : typeof payload.deliveryProof === 'string'
      ? [payload.deliveryProof]
      : payload.workImages || [];

  booking.status = BOOKING_STATUSES.DELIVERED;
  booking.deliveredAt = new Date();
  booking.deliveryNotes = payload.deliveryNotes;
  booking.deliveryProof = proofImages;
  await booking.save();

  // Populate details for Notifications & Email
  const [customer, artisan, job] = await Promise.all([
    User.findById(booking.customer).select('name email phone'),
    User.findById(booking.artisan).select('name email phone'),
    Job.findById(booking.job).select('title'),
  ]);

  const jobTitle = job?.title || 'Job Service';

  // Publish Kafka event
  try {
    await kafkaProducer.sendMessage('notification', {
      type: 'BOOKING_DELIVERED',
      data: {
        bookingId: String(booking._id),
        bookingNumber: booking.bookingNumber,
        customerId: String(booking.customer),
        artisanId: String(booking.artisan),
        deliveredAt: booking.deliveredAt,
      },
    });
  } catch (err: any) {
    logger.warn(`[Kafka] Could not publish BOOKING_DELIVERED: ${err?.message}`);
  }

  // In-App Notification to Customer
  await NotificationServices.createNotification({
    receiver: booking.customer,
    title: 'Work Delivered for Review 📦',
    message: `${artisan?.name || 'Artisan'} has marked Booking #${booking.bookingNumber} as delivered. Please review and confirm completion.`,
    refId: booking._id,
    path: `/account/bookings/${booking._id}`,
    seen: false,
  });

  // Email to Customer
  if (customer && customer.email) {
    const emailData = emailTemplate.bookingDeliveredCustomerEmail({
      customerName: customer.name,
      customerEmail: customer.email,
      artisanName: artisan?.name || 'Artisan',
      jobTitle,
      bookingNumber: booking.bookingNumber,
      bookingId: String(booking._id),
      deliveryNotes: payload.deliveryNotes,
    });
    await emailHelper.sendEmail(emailData);
  }

  return booking;
};

/**
 * 5. REQUEST REVISION (CUSTOMER)
 */
const requestRevision = async (
  bookingId: string,
  customerId: string,
  payload: { revisionNotes: string },
) => {
  const booking = await Booking.findById(bookingId);
  if (!booking) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Booking not found');
  }

  if (booking.customer.toString() !== customerId) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      'Only the job customer can request revisions',
    );
  }

  if (booking.status !== BOOKING_STATUSES.DELIVERED) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Cannot request revision for booking with status: ${booking.status}. It must be in DELIVERED status.`,
    );
  }

  booking.status = BOOKING_STATUSES.REVISION_REQUESTED;
  booking.revisionNotes = payload.revisionNotes;
  booking.revisionCount = (booking.revisionCount || 0) + 1;
  await booking.save();

  // Populate details for notification
  const [customer, artisan, job] = await Promise.all([
    User.findById(booking.customer).select('name email phone'),
    User.findById(booking.artisan).select('name email phone'),
    Job.findById(booking.job).select('title'),
  ]);

  // Kafka Event
  try {
    await kafkaProducer.sendMessage('notification', {
      type: 'BOOKING_REVISION_REQUESTED',
      data: {
        bookingId: String(booking._id),
        bookingNumber: booking.bookingNumber,
        customerId: String(booking.customer),
        artisanId: String(booking.artisan),
        revisionNotes: payload.revisionNotes,
      },
    });
  } catch (err: any) {
    logger.warn(
      `[Kafka] Could not publish BOOKING_REVISION_REQUESTED: ${err?.message}`,
    );
  }

  // In-App Notification to Artisan
  await NotificationServices.createNotification({
    receiver: booking.artisan,
    title: 'Revision Requested by Customer ⚠️',
    message: `${customer?.name || 'Customer'} requested revisions on Booking #${booking.bookingNumber}: "${payload.revisionNotes}". Please review and update your delivery.`,
    refId: booking._id,
    path: `/pro/jobs/${booking._id}`,
    seen: false,
  });

  return booking;
};

/**
 * 6. DISPUTE BOOKING (CUSTOMER OR ARTISAN)
 */
const disputeBooking = async (
  bookingId: string,
  userId: string,
  payload: { reason: string },
) => {
  const booking = await Booking.findById(bookingId);
  if (!booking) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Booking not found');
  }

  const isCustomer = booking.customer.toString() === userId;
  const isArtisan = booking.artisan.toString() === userId;

  if (!isCustomer && !isArtisan) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      'Only the customer or assigned artisan can dispute this booking',
    );
  }

  if (
    booking.status === BOOKING_STATUSES.COMPLETED ||
    booking.status === BOOKING_STATUSES.CANCELLED
  ) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Cannot dispute a booking that is already ${booking.status}`,
    );
  }

  booking.statusBeforeDispute = booking.status;
  booking.status = BOOKING_STATUSES.DISPUTED;
  booking.disputeStatus = 'OPEN';
  booking.disputeResolution = null;
  booking.disputeReason = payload.reason;
  booking.disputedBy = new Types.ObjectId(userId);
  booking.disputedAt = new Date();
  await booking.save();

  // Notify Admin
  await NotificationServices.sendNotificationToAdmins({
    title: 'Booking Dispute Raised ⚠️',
    message: `Dispute opened on Booking #${booking.bookingNumber} by ${isCustomer ? 'Customer' : 'Artisan'}. Reason: "${payload.reason}".`,
    refId: booking._id,
    path: `/bookings?booking=${booking._id}`,
  });

  // Notify Counterparty
  const counterpartyId = isCustomer ? booking.artisan : booking.customer;
  const counterpartyPath = isCustomer
    ? `/pro/jobs/${booking._id}`
    : `/account/bookings/${booking._id}`;

  await NotificationServices.createNotification({
    receiver: counterpartyId,
    title: 'Dispute Raised on Booking ⚠️',
    message: `A dispute was raised on Booking #${booking.bookingNumber}. Nutsumo support has been alerted to review.`,
    refId: booking._id,
    path: counterpartyPath,
    seen: false,
  });

  return booking;
};

/**
 * 7. CONFIRM COMPLETION (CUSTOMER)
 */
const confirmBookingCompletion = async (
  bookingId: string,
  customerId: string,
  payload: ReviewCriteriaInput & { rating?: number; feedback?: string },
) => {
  const booking = await Booking.findById(bookingId);
  if (!booking) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Booking not found');
  }

  if (booking.customer.toString() !== customerId) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      'Only the job customer can confirm completion',
    );
  }

  // Five-criteria review: the overall rating is the average of the criteria.
  const rating = overallRating(payload);
  if (rating !== null) payload.rating = rating;

  if (booking.status !== BOOKING_STATUSES.DELIVERED) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Cannot confirm completion. Artisan has not delivered the work yet (Current status: ${booking.status}).`,
    );
  }

  const completionDate = new Date();
  booking.status = BOOKING_STATUSES.COMPLETED;
  booking.customerConfirmedAt = completionDate;
  booking.completionDate = completionDate;
  booking.payoutStatus = BOOKING_PAYOUT_STATUSES.PENDING;

  if (payload.rating) {
    booking.customerRating = payload.rating;
    if (payload.feedback) {
      booking.customerFeedback = payload.feedback;
    }

    try {
      let reviewDoc = await Review.findOne({ booking: booking._id });
      if (!reviewDoc) {
        reviewDoc = await Review.create({
          booking: booking._id,
          job: booking.job,
          customer: booking.customer,
          artisan: booking.artisan,
          rating: payload.rating,
          comment: payload.feedback || 'Completed successfully',
          ...criteriaFields(payload),
          isPublic: true,
          status: 'ACTIVE',
        });
      }
      booking.review = reviewDoc._id as Types.ObjectId;
      await recalculateArtisanRating(booking.artisan);
    } catch (err: any) {
      logger.warn(
        `[Review] Could not sync Review during completion: ${err?.message}`,
      );
    }
  }

  await booking.save();

  // Mark Job as COMPLETED
  await Job.findByIdAndUpdate(booking.job, {
    status: JOB_STATUSES.COMPLETED,
  });

  // Populate for notifications & emails
  const [customer, artisan, job] = await Promise.all([
    User.findById(booking.customer).select('name email phone'),
    User.findById(booking.artisan).select('name email phone'),
    Job.findById(booking.job).select('title'),
  ]);

  const jobTitle = job?.title || 'Job Service';

  // Kafka Event
  try {
    await kafkaProducer.sendMessage('notification', {
      type: 'BOOKING_COMPLETED',
      data: {
        bookingId: String(booking._id),
        bookingNumber: booking.bookingNumber,
        customerId: String(booking.customer),
        artisanId: String(booking.artisan),
        netPayoutAmount: booking.artisanPayoutAmount,
      },
    });
  } catch (err: any) {
    logger.warn(`[Kafka] Could not publish BOOKING_COMPLETED: ${err?.message}`);
  }

  // In-App Notification to Artisan
  await NotificationServices.createNotification({
    receiver: booking.artisan,
    title: 'Customer Confirmed Completion! 🎉',
    message: `${customer?.name || 'Customer'} confirmed completion of Booking #${booking.bookingNumber}. GH₵ ${Number(booking.artisanPayoutAmount).toFixed(2)} waits for admin approval, then lands in your Nutsumo balance.`,
    refId: booking._id,
    path: `/pro/jobs/${booking._id}`,
    seen: false,
  });

  // In-App Notification to Admins
  await NotificationServices.sendNotificationToAdmins({
    title: 'Payout Ready for Approval',
    message: `Booking #${booking.bookingNumber} completed. Net Artisan Payout: $${Number(booking.artisanPayoutAmount).toFixed(2)}.`,
    refId: booking._id,
    path: '/payouts',
  });

  // Email to Artisan
  if (artisan && artisan.email) {
    const emailData = emailTemplate.bookingCompletionConfirmedArtisanEmail({
      artisanName: artisan.name,
      artisanEmail: artisan.email,
      customerName: customer?.name || 'Customer',
      jobTitle,
      bookingNumber: booking.bookingNumber,
      bookingId: String(booking._id),
      netPayoutAmount: booking.artisanPayoutAmount,
      rating: payload.rating,
      feedback: payload.feedback,
    });
    await emailHelper.sendEmail(emailData);
  }

  return booking;
};

/**
 * 6. APPROVE PAYOUT (ADMIN)
 */
const approveBookingPayout = async (
  bookingId: string,
  adminId: string,
  payload: { notes?: string },
) => {
  const booking = await Booking.findById(bookingId);
  if (!booking) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Booking not found');
  }

  if (booking.status !== BOOKING_STATUSES.COMPLETED) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Cannot approve payout. Booking must be completed (Current status: ${booking.status}).`,
    );
  }

  if (booking.payoutStatus !== BOOKING_PAYOUT_STATUSES.PENDING) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Payout is already ${booking.payoutStatus}. Cannot approve again.`,
    );
  }

  booking.payoutStatus = BOOKING_PAYOUT_STATUSES.APPROVED;
  booking.payoutApprovedAt = new Date();
  booking.payoutApprovedBy = new Types.ObjectId(adminId);
  if (payload.notes) {
    booking.payoutNotes = payload.notes;
  }
  await booking.save();

  // Populate details
  const [artisan, job] = await Promise.all([
    User.findById(booking.artisan).select('name email'),
    Job.findById(booking.job).select('title'),
  ]);

  const jobTitle = job?.title || 'Job Service';

  // Kafka Event
  try {
    await kafkaProducer.sendMessage('notification', {
      type: 'BOOKING_PAYOUT_APPROVED',
      data: {
        bookingId: String(booking._id),
        bookingNumber: booking.bookingNumber,
        artisanId: String(booking.artisan),
        netPayoutAmount: booking.artisanPayoutAmount,
      },
    });
  } catch (err: any) {
    logger.warn(
      `[Kafka] Could not publish BOOKING_PAYOUT_APPROVED: ${err?.message}`,
    );
  }

  // In-App Notification to Artisan
  await NotificationServices.createNotification({
    receiver: booking.artisan,
    title: 'Payout Approved! 🛡️',
    message: `Admin approved GH₵ ${Number(booking.artisanPayoutAmount).toFixed(2)} for Booking #${booking.bookingNumber}. It moves into your Nutsumo balance when the desk releases it.`,
    refId: booking._id,
    path: `/pro/jobs/${booking.job}`,
    seen: false,
  });

  // Email to Artisan
  if (artisan && artisan.email) {
    const emailData = emailTemplate.bookingPayoutApprovedArtisanEmail({
      artisanName: artisan.name,
      artisanEmail: artisan.email,
      jobTitle,
      bookingNumber: booking.bookingNumber,
      bookingId: String(booking._id),
      netPayoutAmount: booking.artisanPayoutAmount,
    });
    await emailHelper.sendEmail(emailData);
  }

  return booking;
};

/**
 * 7. RELEASE PAYOUT (ADMIN / SYSTEM)
 * Platform commission deducted & Net amount transferred/released to Artisan
 */
const releaseBookingPayout = async (
  bookingId: string,
  adminId: string,
  payload: { payoutMethod?: string; notes?: string },
) => {
  const booking = await Booking.findById(bookingId);
  if (!booking) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Booking not found');
  }

  if (booking.status !== BOOKING_STATUSES.COMPLETED) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Cannot release payout. Booking must be COMPLETED (Current status: ${booking.status}).`,
    );
  }

  if (booking.payoutStatus === BOOKING_PAYOUT_STATUSES.RELEASED) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      'Payout for this booking has already been released.',
    );
  }

  if (booking.payoutStatus !== BOOKING_PAYOUT_STATUSES.APPROVED) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      'Approve the payout before releasing it into the artisan balance.',
    );
  }

  const artisanUser = await User.findById(booking.artisan);
  if (!artisanUser) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Artisan not found');
  }

  const credit = await WalletServices.creditReleasedPayout({
    _id: booking._id as Types.ObjectId,
    artisan: booking.artisan as Types.ObjectId,
    artisanPayoutAmount: booking.artisanPayoutAmount,
    bookingNumber: booking.bookingNumber,
  });
  const payoutTransferId = `WALLET-${booking.bookingNumber}`;
  const payoutMethod = 'WALLET';

  if (!credit.alreadyCredited) {
    await Transaction.create({
      user: booking.artisan,
      total_price: booking.artisanPayoutAmount,
      payment_received: booking.artisanPayoutAmount,
      vat: booking.vatAmount,
      nhil: booking.nhilAmount,
      get_fund_levy: booking.getFundLevyAmount,
      platform_fee: booking.platformFee,
      transaction_id: payoutTransferId,
      payment_method: payoutMethod,
      status: TRANSACTION_STATUS.SUCCESS,
      type: TRANSACTION_TYPE.CREDIT,
      category: TRANSACTION_CATEGORY.SERVICE,
      order: booking._id,
    });
  }

  booking.payoutStatus = BOOKING_PAYOUT_STATUSES.RELEASED;
  booking.payoutReleasedAt = new Date();
  booking.payoutReleasedBy = new Types.ObjectId(adminId);
  booking.payoutTransferId = payoutTransferId;
  booking.payoutMethod = payoutMethod;
  booking.paymentStatus = BOOKING_PAYMENT_STATUSES.PAID;
  if (payload.notes) {
    booking.payoutNotes = payload.notes;
  }
  await booking.save();

  // Increment completedJobs on ArtisanProfile
  try {
    await ArtisanProfile.findOneAndUpdate(
      { user: booking.artisan },
      { $inc: { completedJobs: 1 } },
    );
  } catch (profErr: any) {
    logger.warn(
      `[ArtisanProfile] Could not increment completedJobs: ${profErr?.message}`,
    );
  }

  // Populate job for notification and email
  const job = await Job.findById(booking.job).select('title');
  const jobTitle = job?.title || 'Job Service';

  // Kafka Event
  try {
    await kafkaProducer.sendMessage('notification', {
      type: 'BOOKING_PAYOUT_RELEASED',
      data: {
        bookingId: String(booking._id),
        bookingNumber: booking.bookingNumber,
        artisanId: String(booking.artisan),
        netPayoutAmount: booking.artisanPayoutAmount,
        nhilAmount: booking.nhilAmount,
        getFundLevyAmount: booking.getFundLevyAmount,
        platformFee: booking.platformFee,
        payoutTransferId,
      },
    });
  } catch (err: any) {
    logger.warn(
      `[Kafka] Could not publish BOOKING_PAYOUT_RELEASED: ${err?.message}`,
    );
  }

  // Escrow released: this can be the referred user's first qualifying job.
  await ReferralRewardServices.onPayoutReleased({
    _id: booking._id as Types.ObjectId,
    customer: booking.customer as Types.ObjectId,
    artisan: booking.artisan as Types.ObjectId,
    totalAmount: booking.totalAmount,
    platformServiceFeeAmount: booking.platformServiceFeeAmount,
    platformServiceFeeRate: booking.platformServiceFeeRate,
    paymentStatus: booking.paymentStatus,
  });

  // Nutsumo Rewards: the customer earns points for a completed, paid job.
  await RewardServices.earnForBooking({
    _id: booking._id,
    customer: booking.customer,
    totalAmount: booking.totalAmount,
    bookingNumber: booking.bookingNumber,
  });

  // In-App Notification to Artisan
  await NotificationServices.createNotification({
    receiver: booking.artisan,
    title: 'Payout Released! 💵',
    message: `GH₵ ${Number(booking.artisanPayoutAmount).toFixed(2)} from Booking #${booking.bookingNumber} is now in your Nutsumo balance. Withdraw it from Overview to your bank or mobile money.`,
    refId: booking._id,
    path: '/pro',
    seen: false,
  });

  // Email to Artisan
  if (artisanUser && artisanUser.email) {
    const emailData = emailTemplate.bookingPayoutReleasedArtisanEmail({
      artisanName: artisanUser.name,
      artisanEmail: artisanUser.email,
      jobTitle,
      bookingNumber: booking.bookingNumber,
      bookingId: String(booking._id),
      totalAmount: booking.totalAmount,
      vatAmount: booking.vatAmount,
      nhilAmount: booking.nhilAmount,
      getFundLevyAmount: booking.getFundLevyAmount,
      platformFee: booking.platformFee,
      platformServiceFeeAmount: booking.platformServiceFeeAmount,
      netPayoutAmount: booking.artisanPayoutAmount,
      payoutMethod,
      payoutTransferId,
    });
    await emailHelper.sendEmail(emailData);
  }

  return booking;
};

/**
 * 8. GET MY BOOKINGS (CUSTOMER OR ARTISAN)
 */
const getMyBookings = async (
  userId: string,
  userRole: USER_ROLES,
  query: Record<string, any>,
) => {
  const filter: Record<string, any> = {};

  if (userRole === USER_ROLES.ARTISAN) {
    filter.artisan = new Types.ObjectId(userId);
  } else {
    filter.customer = new Types.ObjectId(userId);
  }

  const qb = new QueryBuilder(
    Booking.find(filter).populate([
      {
        path: 'job',
        select:
          'title location budget status category service images preferredDate postCode',
      },
      {
        path: 'customer',
        select: 'name image location',
      },
      {
        path: 'artisan',
        select: 'name image location verified',
      },
      {
        path: 'quotation',
        select: 'proposedAmount rateType estimatedDuration message',
      },
      {
        path: 'review',
        select:
          'rating comment reply qualityRating communicationRating timelinessRating professionalismRating valueRating createdAt',
      },
    ]),
    query,
  )
    .search(BOOKING_SEARCHABLE_FIELDS)
    .filter(['status', 'paymentStatus', 'payoutStatus'])
    .fields()
    .sort()
    .paginate();

  const [bookings, pagination] = await Promise.all([
    qb.modelQuery.lean().exec(),
    qb.getPaginationInfo(),
  ]);
  bookings.forEach(hideTrackingPoint);

  return { bookings, pagination };
};

/**
 * 9. GET ALL BOOKINGS (ADMIN ONLY)
 */
const getAllBookingsAdmin = async (query: Record<string, any>) => {
  const qb = new QueryBuilder(
    Booking.find().populate([
      {
        path: 'job',
        select: 'title location budget status category service images postCode',
      },
      {
        path: 'customer',
        select: 'name email phone image location',
      },
      {
        path: 'artisan',
        select: 'name email phone image location verified',
      },
      {
        path: 'quotation',
        select: 'proposedAmount rateType estimatedDuration message',
      },
      {
        path: 'payoutApprovedBy',
        select: 'name email',
      },
      {
        path: 'payoutReleasedBy',
        select: 'name email',
      },
    ]),
    query,
  )
    .search(BOOKING_SEARCHABLE_FIELDS)
    .filter()
    .fields()
    .sort()
    .paginate();

  const [bookings, pagination] = await Promise.all([
    qb.modelQuery.lean().exec(),
    qb.getPaginationInfo(),
  ]);
  bookings.forEach(hideTrackingPoint);

  return { bookings, pagination };
};

/**
 * 10. GET SINGLE BOOKING
 */
const getSingleBooking = async (
  bookingId: string,
  userId: string,
  isAdmin = false,
) => {
  const booking = await Booking.findById(bookingId)
    .populate([
      {
        path: 'job',
        select:
          'title description location budget status preferredDate images postCode category service',
      },
      {
        path: 'customer',
        select: 'name email phone image location',
      },
      {
        path: 'artisan',
        select: 'name email phone image location verified',
      },
      {
        path: 'quotation',
        select: 'proposedAmount rateType estimatedDuration message acceptedAt',
      },
      {
        path: 'payoutApprovedBy',
        select: 'name email',
      },
      {
        path: 'payoutReleasedBy',
        select: 'name email',
      },
      {
        path: 'review',
        select:
          'rating comment qualityRating communicationRating timelinessRating professionalismRating valueRating reply createdAt',
      },
    ])
    .lean();

  if (!booking) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Booking not found');
  }

  const isCustomer = booking.customer?._id?.toString() === userId;
  const isArtisan = booking.artisan?._id?.toString() === userId;

  if (!isAdmin && !isCustomer && !isArtisan) {
    throw new ApiError(
      StatusCodes.FORBIDDEN,
      'You are not authorized to view this booking',
    );
  }

  // Contact privacy: participants talk through Nutsumo chat, never by phone/email.
  if (!isAdmin) stripContactDetails(booking, ['customer', 'artisan']);
  hideTrackingPoint(booking);

  return booking;
};

/**
 * 11. RESOLVE DISPUTE (ADMIN)
 *  - RELEASE_TO_ARTISAN: the work stands; booking completes and the payout
 *    goes through the normal approve → release steps.
 *  - REFUND_CUSTOMER: the customer gets the escrow back (Stripe refund, or a
 *    manual refund recorded with a reference); the booking is cancelled.
 *  - RESUME_WORK: the dispute is closed and the booking returns to the stage
 *    it was at.
 */
const resolveDispute = async (
  bookingId: string,
  adminId: string,
  payload: {
    decision: DisputeDecision;
    notes: string;
    refundMethod?: 'STRIPE' | 'PAYSTACK' | 'MANUAL';
    refundReference?: string;
  },
) => {
  const booking = await Booking.findById(bookingId);
  if (!booking) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Booking not found');
  }
  if (booking.status !== BOOKING_STATUSES.DISPUTED) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      `Only disputed bookings can be resolved (current status: ${booking.status}).`,
    );
  }

  const now = new Date();
  const resolution = {
    decision: payload.decision,
    notes: payload.notes,
    refundAmount: 0,
    refundReference: '',
    resolvedBy: new Types.ObjectId(adminId),
    resolvedAt: now,
  };
  let customerMessage = '';
  let artisanMessage = '';

  if (payload.decision === 'RELEASE_TO_ARTISAN') {
    const paid =
      booking.paymentStatus === BOOKING_PAYMENT_STATUSES.ESCROW_HELD ||
      booking.paymentStatus === BOOKING_PAYMENT_STATUSES.PAID;
    if (!paid) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        'This booking was never paid, so there is nothing to release.',
      );
    }
    booking.status = BOOKING_STATUSES.COMPLETED;
    booking.completionDate = booking.completionDate || now;
    booking.customerConfirmedAt = booking.customerConfirmedAt || now;
    booking.payoutStatus = BOOKING_PAYOUT_STATUSES.PENDING;
    await Job.findByIdAndUpdate(booking.job, { status: JOB_STATUSES.COMPLETED });
    customerMessage = `Nutsumo closed the dispute on Booking #${booking.bookingNumber} in the professional's favour. The booking is now completed.`;
    artisanMessage = `The dispute on Booking #${booking.bookingNumber} was resolved in your favour. Your payout is queued for approval.`;
  } else if (payload.decision === 'REFUND_CUSTOMER') {
    if (booking.payoutStatus === BOOKING_PAYOUT_STATUSES.RELEASED) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        'The payout was already released to the professional; a refund must be handled manually.',
      );
    }
    const refundAmount = payableAmount(booking);
    const wasPaid =
      booking.paymentStatus === BOOKING_PAYMENT_STATUSES.ESCROW_HELD ||
      booking.paymentStatus === BOOKING_PAYMENT_STATUSES.PAID;

    if (wasPaid) {
      // Any method but MANUAL refunds through the provider the customer paid with.
      if (payload.refundMethod !== 'MANUAL' && booking.paymentProvider === 'paystack') {
        if (!booking.paystackReference) {
          throw new ApiError(
            StatusCodes.BAD_REQUEST,
            'No Paystack payment was found for this booking. Refund it manually and record the reference.',
          );
        }
        const refund = await paystack.refund({
          transaction: booking.paystackReference,
          amount: toPesewas(refundAmount),
          merchant_note: `Dispute refund, booking #${booking.bookingNumber}`,
        });
        const refundRef = String(refund?.id || booking.paystackReference);
        booking.refundId = refundRef;
        resolution.refundReference = refundRef;
      } else if (payload.refundMethod !== 'MANUAL') {
        const paymentIntent = booking.stripePaymentIntentId;
        if (!paymentIntent || !paymentIntent.startsWith('pi_')) {
          throw new ApiError(
            StatusCodes.BAD_REQUEST,
            'No Stripe payment was found for this booking. Refund it manually and record the reference.',
          );
        }
        const refund = await stripe.refunds.create({
          payment_intent: paymentIntent,
          amount: Math.round(refundAmount * 100),
          metadata: { bookingId: String(booking._id), reason: 'dispute_refund' },
        });
        booking.refundId = refund.id;
        resolution.refundReference = refund.id;
      } else {
        if (!payload.refundReference) {
          throw new ApiError(
            StatusCodes.BAD_REQUEST,
            'Add the reference of the manual refund (e.g. the MoMo or bank transaction id).',
          );
        }
        booking.refundId = payload.refundReference;
        resolution.refundReference = payload.refundReference;
      }
      booking.refundAmount = refundAmount;
      resolution.refundAmount = refundAmount;
      booking.paymentStatus = BOOKING_PAYMENT_STATUSES.REFUNDED;

      await Transaction.create({
        user: booking.customer,
        total_price: refundAmount,
        payment_received: refundAmount,
        transaction_id: `REFUND-${booking.bookingNumber}`,
        payment_method:
          payload.refundMethod === 'MANUAL' ? 'MANUAL' : booking.paymentProvider === 'paystack' ? 'paystack' : 'card',
        status: TRANSACTION_STATUS.SUCCESS,
        type: TRANSACTION_TYPE.DEBIT,
        category: TRANSACTION_CATEGORY.SERVICE,
        order: booking._id,
      });
    }

    booking.payoutStatus = BOOKING_PAYOUT_STATUSES.REJECTED;
    booking.status = BOOKING_STATUSES.CANCELLED;
    booking.cancelledAt = now;
    booking.cancelledBy = new Types.ObjectId(adminId);
    booking.cancellationReason = `Dispute resolved with a refund: ${payload.notes}`;
    await Job.findByIdAndUpdate(booking.job, { status: JOB_STATUSES.CANCELLED });
    // Any referral reward this booking produced is taken back.
    await ReferralRewardServices.onBookingRefunded(booking._id as Types.ObjectId);
    // Points spent on it come back; points it earned are taken back.
    await RewardServices.onBookingRefunded(booking as any);
    customerMessage = wasPaid
      ? `Nutsumo resolved the dispute on Booking #${booking.bookingNumber} with a refund of GH₵ ${refundAmount.toFixed(2)}.`
      : `Nutsumo closed the dispute on Booking #${booking.bookingNumber} and cancelled the booking.`;
    artisanMessage = `The dispute on Booking #${booking.bookingNumber} was resolved with a refund to the customer. The booking is cancelled.`;
  } else {
    const resumeTo = (booking.statusBeforeDispute as any) || BOOKING_STATUSES.IN_PROGRESS;
    booking.status = [
      BOOKING_STATUSES.COMPLETED,
      BOOKING_STATUSES.CANCELLED,
      BOOKING_STATUSES.DISPUTED,
    ].includes(resumeTo)
      ? BOOKING_STATUSES.IN_PROGRESS
      : resumeTo;
    customerMessage = `The dispute on Booking #${booking.bookingNumber} was closed. The booking continues from where it was.`;
    artisanMessage = customerMessage;
  }

  booking.disputeStatus = 'RESOLVED';
  booking.disputeResolution = resolution;
  if (payload.notes) {
    customerMessage += ` Note from Nutsumo: "${payload.notes}"`;
    artisanMessage += ` Note from Nutsumo: "${payload.notes}"`;
  }
  await booking.save();

  await Promise.all([
    NotificationServices.createNotification({
      receiver: booking.customer,
      title: 'Dispute resolved',
      message: customerMessage,
      refId: booking._id,
      path: `/account/bookings/${booking._id}`,
      seen: false,
    }),
    NotificationServices.createNotification({
      receiver: booking.artisan,
      title: 'Dispute resolved',
      message: artisanMessage,
      refId: booking._id,
      path: `/pro/jobs/${booking.job}`,
      seen: false,
    }),
  ]);

  return booking;
};

/**
 * 12. FINANCIAL OVERVIEW (ADMIN)
 * Money in (what customers paid), split into taxes, the Nutsumo platform fee,
 * referral discounts Nutsumo covered and professional payouts.
 */
const getFinancialOverview = async (query: { days?: string | number }) => {
  const days = Math.min(365, Math.max(7, Number(query.days) || 30));
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const seriesStart = new Date(startOfToday);
  seriesStart.setDate(seriesStart.getDate() - (days - 1));

  const paidStatuses = [
    BOOKING_PAYMENT_STATUSES.ESCROW_HELD,
    BOOKING_PAYMENT_STATUSES.PAID,
  ];
  const collected = {
    $ifNull: [
      '$amountPayable',
      { $subtract: ['$totalAmount', { $ifNull: ['$discountAmount', 0] }] },
    ],
  };
  // VAT is no longer charged; old bookings that had it are reported apart as legacyVat.
  const taxes = {
    $add: [
      { $ifNull: ['$nhilAmount', 0] },
      { $ifNull: ['$getFundLevyAmount', 0] },
    ],
  };
  const sums = {
    bookings: { $sum: 1 },
    jobValue: { $sum: '$totalAmount' },
    collected: { $sum: collected },
    legacyVat: { $sum: { $ifNull: ['$vatAmount', 0] } },
    nhil: { $sum: { $ifNull: ['$nhilAmount', 0] } },
    getFund: { $sum: { $ifNull: ['$getFundLevyAmount', 0] } },
    taxes: { $sum: taxes },
    platformFees: { $sum: { $ifNull: ['$platformServiceFeeAmount', 0] } },
    discounts: { $sum: { $ifNull: ['$discountAmount', 0] } },
    rewardDiscounts: { $sum: { $ifNull: ['$rewardDiscount', 0] } },
    artisanNet: { $sum: { $ifNull: ['$artisanPayoutAmount', 0] } },
  };

  const [totals, today, month, series, payoutGroups, refunds, disputes] =
    await Promise.all([
      Booking.aggregate([
        { $match: { paymentStatus: { $in: paidStatuses } } },
        { $group: { _id: null, ...sums } },
      ]),
      Booking.aggregate([
        { $match: { paymentStatus: { $in: paidStatuses }, paidAt: { $gte: startOfToday } } },
        { $group: { _id: null, ...sums } },
      ]),
      Booking.aggregate([
        { $match: { paymentStatus: { $in: paidStatuses }, paidAt: { $gte: startOfMonth } } },
        { $group: { _id: null, ...sums } },
      ]),
      Booking.aggregate([
        { $match: { paymentStatus: { $in: paidStatuses }, paidAt: { $gte: seriesStart } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$paidAt' } },
            ...sums,
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Booking.aggregate([
        {
          $match: {
            paymentStatus: { $in: paidStatuses },
            status: { $ne: BOOKING_STATUSES.CANCELLED },
          },
        },
        {
          $group: {
            _id: { status: '$status', payoutStatus: '$payoutStatus' },
            count: { $sum: 1 },
            amount: { $sum: { $ifNull: ['$artisanPayoutAmount', 0] } },
          },
        },
      ]),
      Booking.aggregate([
        { $match: { paymentStatus: BOOKING_PAYMENT_STATUSES.REFUNDED } },
        { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: { $ifNull: ['$refundAmount', 0] } } } },
      ]),
      Booking.countDocuments({ status: BOOKING_STATUSES.DISPUTED }),
    ]);

  const shape = (row?: any) => {
    const r = row || {};
    const platformFees = money(r.platformFees);
    const discounts = money(r.discounts);
    return {
      bookings: r.bookings || 0,
      jobValue: money(r.jobValue),
      collected: money(r.collected),
      taxes: {
        nhil: money(r.nhil),
        getFund: money(r.getFund),
        total: money(r.taxes),
      },
      /** VAT withheld on bookings made before VAT was removed (0 for new bookings). */
      legacyVat: money(r.legacyVat),
      platformFees,
      /** All customer discounts Nutsumo covered (Nutsumo Rewards points included). */
      referralDiscounts: discounts,
      rewardDiscounts: money(r.rewardDiscounts),
      platformNetEarnings: money(platformFees - discounts),
      artisanNet: money(r.artisanNet),
    };
  };

  const byDay = new Map(series.map((row: any) => [row._id, row]));
  const daily = Array.from({ length: days }, (_, i) => {
    const d = new Date(seriesStart);
    d.setDate(d.getDate() + i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const s = shape(byDay.get(key));
    return {
      date: key,
      bookings: s.bookings,
      collected: s.collected,
      taxes: s.taxes.total,
      platformFees: s.platformFees,
      platformNetEarnings: s.platformNetEarnings,
    };
  });

  const payouts = { inEscrow: 0, awaitingApproval: 0, approved: 0, released: 0 };
  const payoutCounts = { inEscrow: 0, awaitingApproval: 0, approved: 0, released: 0 };
  for (const g of payoutGroups) {
    const { status, payoutStatus } = g._id;
    let bucket: keyof typeof payouts = 'inEscrow';
    if (payoutStatus === BOOKING_PAYOUT_STATUSES.RELEASED) bucket = 'released';
    else if (payoutStatus === BOOKING_PAYOUT_STATUSES.APPROVED) bucket = 'approved';
    else if (status === BOOKING_STATUSES.COMPLETED) bucket = 'awaitingApproval';
    payouts[bucket] += g.amount;
    payoutCounts[bucket] += g.count;
  }

  return {
    currency: 'GHS',
    days,
    total: shape(totals[0]),
    today: shape(today[0]),
    thisMonth: shape(month[0]),
    daily,
    payouts: {
      inEscrow: money(payouts.inEscrow),
      awaitingApproval: money(payouts.awaitingApproval),
      approved: money(payouts.approved),
      released: money(payouts.released),
      counts: payoutCounts,
    },
    refunds: { count: refunds[0]?.count || 0, amount: money(refunds[0]?.amount) },
    openDisputes: disputes,
  };
};

export const BookingServices = {
  createBookingCheckoutSession,
  verifyBookingPayment,
  startWork,
  deliverBooking,
  requestRevision,
  disputeBooking,
  confirmBookingCompletion,
  approveBookingPayout,
  releaseBookingPayout,
  getMyBookings,
  getAllBookingsAdmin,
  getSingleBooking,
  resolveDispute,
  getFinancialOverview,
};
