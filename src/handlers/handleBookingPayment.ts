import mongoose, { Types } from 'mongoose';
import Stripe from 'stripe';
import { Booking } from '../app/modules/booking/booking.model';
import {
  BOOKING_STATUSES,
  BOOKING_PAYMENT_STATUSES,
} from '../app/modules/booking/booking.constants';
import { Transaction } from '../app/modules/transaction/transaction.model';
import {
  TRANSACTION_CATEGORY,
  TRANSACTION_STATUS,
  TRANSACTION_TYPE,
} from '../enums/transaction';
import { Job } from '../app/modules/job/job.model';
import { JOB_STATUSES } from '../app/modules/job/job.constants';
import { User } from '../app/modules/user/user.model';
import { NotificationServices } from '../app/modules/notification/notification.service';
import { emailHelper } from '../helpers/emailHelper';
import { emailTemplate } from '../shared/emailTemplate';
import { kafkaProducer } from '../tools/kafka/kafka-producers/kafka.producer';
import { logger } from '../shared/logger';
import { RewardServices } from '../app/modules/reward/reward.service';

/**
 * A completed payment, whichever provider took it. A Stripe Checkout Session
 * fits as-is; Paystack payments are passed with provider 'paystack', the
 * transaction reference as `id`, and the amount in pesewas.
 */
export type PaidCheckout = Pick<Stripe.Checkout.Session, 'id'> & {
  payment_intent?: Stripe.Checkout.Session['payment_intent'];
  amount_total?: number | null;
  payment_method_types?: string[];
  metadata?: Record<string, string> | null;
  provider?: 'stripe' | 'paystack';
};

export const handleBookingPayment = async (checkoutSession: PaidCheckout) => {
  const provider = checkoutSession.provider || 'stripe';
  const metadata = checkoutSession?.metadata || {};
  const bookingId = metadata?.bookingId;

  if (!bookingId || !Types.ObjectId.isValid(bookingId)) {
    logger.warn(
      '[BookingPayment] No valid bookingId found in session metadata',
    );
    return;
  }

  const paymentTxnId =
    (checkoutSession.payment_intent as string) || checkoutSession.id;

  let session: mongoose.ClientSession | null = null;
  let useTransaction = false;

  try {
    session = await mongoose.startSession();
    session.startTransaction();
    useTransaction = true;
  } catch {
    session = null;
    useTransaction = false;
  }

  try {
    // 1. Check idempotency: Has this transaction already been processed?
    const existingTransaction = session
      ? await Transaction.findOne({
          transaction_id: { $in: [checkoutSession.id, paymentTxnId] },
        }).session(session)
      : await Transaction.findOne({
          transaction_id: { $in: [checkoutSession.id, paymentTxnId] },
        });

    if (existingTransaction) {
      logger.info(
        `[BookingPayment] Transaction already processed for ID: ${paymentTxnId}`,
      );
      if (useTransaction && session) {
        await session.abortTransaction();
        session.endSession();
      }
      return;
    }

    // 2. Fetch Booking
    const booking = session
      ? await Booking.findById(bookingId).session(session)
      : await Booking.findById(bookingId);

    if (!booking) {
      logger.error(`[BookingPayment] Booking not found for ID: ${bookingId}`);
      if (useTransaction && session) {
        await session.abortTransaction();
        session.endSession();
      }
      return;
    }

    // If already in escrow or paid, avoid duplicate state transition
    if (
      booking.paymentStatus === BOOKING_PAYMENT_STATUSES.ESCROW_HELD ||
      booking.paymentStatus === BOOKING_PAYMENT_STATUSES.PAID
    ) {
      logger.info(
        `[BookingPayment] Booking #${booking.bookingNumber} is already paid or held in escrow`,
      );
      if (useTransaction && session) {
        await session.abortTransaction();
        session.endSession();
      }
      return;
    }

    // 3. Update Booking to ESCROW_HELD & CONFIRMED
    booking.paymentStatus = BOOKING_PAYMENT_STATUSES.ESCROW_HELD;
    booking.status = BOOKING_STATUSES.CONFIRMED;
    booking.paymentProvider = provider;
    if (provider === 'paystack') {
      booking.paystackReference = checkoutSession.id;
    } else {
      booking.stripePaymentIntentId = paymentTxnId;
      booking.stripeSessionId = checkoutSession.id;
    }
    booking.paidAt = new Date();

    if (session) {
      await booking.save({ session });
    } else {
      await booking.save();
    }

    // 4. Update Job status to BOOKED
    if (session) {
      await Job.findByIdAndUpdate(
        booking.job,
        { status: JOB_STATUSES.BOOKED },
        { session },
      );
    } else {
      await Job.findByIdAndUpdate(booking.job, { status: JOB_STATUSES.BOOKED });
    }

    // 5. Create Transaction Record
    const amountCharged =
      typeof booking.amountPayable === 'number'
        ? booking.amountPayable
        : booking.totalAmount;
    const amountReceived = checkoutSession.amount_total
      ? checkoutSession.amount_total / 100
      : amountCharged;

    const transactionPayload = {
      user: booking.customer,
      total_price: booking.totalAmount,
      payment_received: amountReceived,
      vat: booking.vatAmount,
      nhil: booking.nhilAmount,
      get_fund_levy: booking.getFundLevyAmount,
      platform_fee: booking.platformFee,
      transaction_id: paymentTxnId,
      payment_intent_id:
        typeof checkoutSession.payment_intent === 'string'
          ? checkoutSession.payment_intent
          : undefined,
      payment_method:
        provider === 'paystack'
          ? `paystack:${checkoutSession.payment_method_types?.[0] || 'card'}`
          : checkoutSession.payment_method_types?.[0] || 'card',
      status: TRANSACTION_STATUS.SUCCESS,
      type: TRANSACTION_TYPE.CREDIT,
      category: TRANSACTION_CATEGORY.SERVICE,
      order: booking._id,
    };

    if (session) {
      await Transaction.create([transactionPayload], { session });
    } else {
      await Transaction.create(transactionPayload);
    }

    // Commit Transaction
    if (useTransaction && session) {
      await session.commitTransaction();
      session.endSession();
    }

    logger.info(
      `[BookingPayment] Successfully processed Escrow payment for Booking #${booking.bookingNumber}`,
    );

    // Recurring plans: keep the card for the next visits and start the plan
    // of a job posted as recurring. Never blocks the payment.
    try {
      const { RecurringServices } = await import('../app/modules/recurring/recurring.service');
      await RecurringServices.afterBookingPaid(String(booking._id), paymentTxnId);
    } catch (recurringErr: any) {
      logger.warn(`[Recurring] After-payment step failed: ${recurringErr?.message || recurringErr}`);
    }

    // Nutsumo Rewards: if the customer paid an older checkout at the full price
    // while points were held for a discounted one, give those points back.
    if ((booking.rewardPointsRedeemed || 0) > 0 && amountReceived >= booking.totalAmount - 0.01) {
      try {
        await RewardServices.releaseForBooking(
          booking as any,
          String(booking.customer),
          `Booking #${booking.bookingNumber} was paid in full: points returned`,
        );
        await booking.save();
      } catch (rewardErr: any) {
        logger.warn(`[Rewards] Could not return held points: ${rewardErr?.message || rewardErr}`);
      }
    }

    // 6. Fetch details for Notifications and Emails
    const [customer, artisan, job] = await Promise.all([
      User.findById(booking.customer).select('name email phone'),
      User.findById(booking.artisan).select('name email phone'),
      Job.findById(booking.job).select('title location'),
    ]);

    const jobTitle = job?.title || 'Job Service';

    // 7. Post-Transaction Kafka Event
    try {
      await kafkaProducer.sendMessage('notification', {
        type: 'BOOKING_PAYMENT_ESCROW_HELD',
        data: {
          bookingId: String(booking._id),
          bookingNumber: booking.bookingNumber,
          customerId: String(booking.customer),
          artisanId: String(booking.artisan),
          amount: booking.totalAmount,
          transactionId: paymentTxnId,
        },
      });
    } catch (err: any) {
      logger.warn(
        `[Kafka] Could not publish BOOKING_PAYMENT_ESCROW_HELD: ${err?.message}`,
      );
    }

    // 8. In-App Notifications
    // To Customer
    await NotificationServices.createNotification({
      receiver: booking.customer,
      title: 'Payment Secured in Escrow 🛡️',
      message: `Your payment of GH₵ ${Number(amountCharged).toFixed(2)} for Booking #${booking.bookingNumber} is securely held in Escrow. The artisan has been notified to start work.`,
      refId: booking._id,
      path: `/account/bookings/${booking._id}`,
      seen: false,
    });

    // To Artisan
    await NotificationServices.createNotification({
      receiver: booking.artisan,
      title: 'Escrow Payment Secured! 💰',
      message: `The customer has funded Booking #${booking.bookingNumber} (GH₵ ${Number(booking.totalAmount).toFixed(2)}). You can now begin work safely!`,
      refId: booking._id,
      path: `/pro/jobs/${booking.job}`,
      seen: false,
    });

    // To Admins
    await NotificationServices.sendNotificationToAdmins({
      title: 'New Escrow Payment Received',
      message: `${customer?.name || 'Customer'} paid GH₵ ${Number(amountCharged).toFixed(2)} for Booking #${booking.bookingNumber}.`,
      refId: booking._id,
      path: `/admin/bookings/${booking._id}`,
    });

    // 9. Send Emails
    if (customer && customer.email) {
      const customerEmailData = emailTemplate.bookingEscrowPaymentCustomerEmail(
        {
          customerName: customer.name,
          customerEmail: customer.email,
          artisanName: artisan?.name || 'Artisan',
          jobTitle,
          bookingNumber: booking.bookingNumber,
          bookingId: String(booking._id),
          amount: amountCharged,
          transactionId: paymentTxnId,
        },
      );
      await emailHelper.sendEmail(customerEmailData);
    }

    if (artisan && artisan.email) {
      const artisanEmailData = emailTemplate.bookingEscrowPaymentArtisanEmail({
        artisanName: artisan.name,
        artisanEmail: artisan.email,
        customerName: customer?.name || 'Customer',
        jobTitle,
        bookingNumber: booking.bookingNumber,
        bookingId: String(booking._id),
        totalAmount: booking.totalAmount,
        artisanPayoutAmount: booking.artisanPayoutAmount,
      });
      await emailHelper.sendEmail(artisanEmailData);
    }
  } catch (error: any) {
    if (useTransaction && session && session.inTransaction()) {
      await session.abortTransaction();
    }
    if (session) {
      session.endSession();
    }
    logger.error(`[BookingPayment Error]: ${error?.message || error}`);
    throw error;
  }
};
