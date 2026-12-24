import Stripe from 'stripe';
import { StatusCodes } from 'http-status-codes';
import stripe from '../../../config/stripe';
import config from '../../../config';
import ApiError from '../../../errors/ApiError';
import { logger } from '../../../shared/logger';
import { User } from '../user/user.model';
import { Booking } from '../booking/booking.model';
import { BOOKING_PAYMENT_STATUSES } from '../booking/booking.constants';
import { SettingsServices } from '../settings/settings.service';
import { handleBookingPayment } from '../../../handlers/handleBookingPayment';
import { PaystackServices } from '../payment/paystack.service';

const money = (value: number) => Number((Number(value) || 0).toFixed(2));

const payable = (booking: any) =>
  typeof booking.amountPayable === 'number'
    ? booking.amountPayable
    : money(booking.totalAmount - (booking.discountAmount || 0));

/** The customer's Stripe customer id, created on first use. */
export const ensureStripeCustomer = async (userId: string) => {
  const user = await User.findById(userId).select('name email phone paymentProfile');
  if (!user) throw new ApiError(StatusCodes.NOT_FOUND, 'User not found');
  const existing = (user as any).paymentProfile?.stripeCustomerId;
  if (existing) return existing as string;

  const customer = await stripe.customers.create({
    email: user.email || undefined,
    name: user.name || undefined,
    metadata: { userId: String(user._id) },
  });
  await User.updateOne(
    { _id: user._id },
    { $set: { 'paymentProfile.stripeCustomerId': customer.id } },
  );
  return customer.id;
};

/**
 * Checkout fields for a booking payment. Recurring bookings attach a Stripe
 * customer and keep the card for the next visits; others keep using the email.
 */
export const checkoutCustomerParams = async (
  customerId: string,
  email: string | undefined,
  saveCard: boolean,
): Promise<Partial<Stripe.Checkout.SessionCreateParams>> => {
  if (!saveCard) return { customer_email: email };
  try {
    const customer = await ensureStripeCustomer(customerId);
    return {
      customer,
      payment_intent_data: { setup_future_usage: 'off_session' },
    };
  } catch (error: any) {
    logger.warn(`[Recurring] Could not attach Stripe customer: ${error?.message || error}`);
    return { customer_email: email };
  }
};

const storeCard = async (userId: string, customerId: string, pm: Stripe.PaymentMethod) => {
  await User.updateOne(
    { _id: userId },
    {
      $set: {
        'paymentProfile.stripeCustomerId': customerId,
        'paymentProfile.paymentMethodId': pm.id,
        'paymentProfile.cardBrand': pm.card?.brand || null,
        'paymentProfile.cardLast4': pm.card?.last4 || null,
        'paymentProfile.cardExpMonth': pm.card?.exp_month || null,
        'paymentProfile.cardExpYear': pm.card?.exp_year || null,
        'paymentProfile.savedAt': new Date(),
      },
    },
  );
};

/** After a recurring booking is paid, keep the card it was paid with. */
export const saveCardFromPaymentIntent = async (userId: string, paymentIntentId: string) => {
  if (!paymentIntentId?.startsWith('pi_')) return;
  const pi = await stripe.paymentIntents.retrieve(paymentIntentId, {
    expand: ['payment_method'],
  });
  const pm = pi.payment_method as Stripe.PaymentMethod | null;
  const customer = typeof pi.customer === 'string' ? pi.customer : pi.customer?.id;
  if (!pm || typeof pm === 'string' || !customer || pi.setup_future_usage !== 'off_session') return;
  await storeCard(userId, customer, pm);
};

/**
 * Page where the customer saves a card for auto-pay: Stripe Checkout (mode
 * "setup"), or Paystack (a GH₵ 1 card check that is refunded straight away).
 */
export const createCardSetupSession = async (userId: string, requested?: unknown) => {
  const provider = await SettingsServices.resolvePaymentProvider(requested);
  if (provider === 'paystack') return PaystackServices.startCardSetup(userId);
  const customer = await ensureStripeCustomer(userId);
  const session = await stripe.checkout.sessions.create({
    mode: 'setup',
    customer,
    payment_method_types: ['card'],
    success_url: `${config.frontend_url}/payment/success?type=card&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.frontend_url}/payment/cancel?type=card`,
    metadata: { type: 'SAVE_CARD', userId },
  } as Stripe.Checkout.SessionCreateParams);
  if (!session.url) {
    throw new ApiError(StatusCodes.INTERNAL_SERVER_ERROR, 'Could not open the card page');
  }
  return { provider: 'stripe' as const, checkoutUrl: session.url, sessionId: session.id };
};

/** Saves the card from a completed setup page (webhook or app verify call). */
export const saveCardFromSetupSession = async (sessionId: string, userId?: string) => {
  if (sessionId?.startsWith('nts-card-')) {
    // Paystack reference
    if (!userId) throw new ApiError(StatusCodes.BAD_REQUEST, 'Sign in to save a card');
    const result = await PaystackServices.verifyForUser(sessionId, userId);
    if (result.type !== 'SAVE_CARD') throw new ApiError(StatusCodes.BAD_REQUEST, 'This is not a card setup payment');
    if (!result.card) {
      throw new ApiError(
        StatusCodes.BAD_REQUEST,
        result.paid ? "This card can't be used for automatic payments. Please try another card." : 'The card was not saved yet',
      );
    }
    return getSavedCard(userId);
  }
  const session = await stripe.checkout.sessions.retrieve(sessionId, {
    expand: ['setup_intent', 'setup_intent.payment_method'],
  });
  if (session.mode !== 'setup' || session.metadata?.type !== 'SAVE_CARD') {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'This is not a card setup session');
  }
  const owner = session.metadata?.userId;
  if (userId && owner !== userId) {
    throw new ApiError(StatusCodes.FORBIDDEN, 'This card page belongs to another account');
  }
  const intent = session.setup_intent as Stripe.SetupIntent | null;
  const pm = intent?.payment_method as Stripe.PaymentMethod | null;
  const customer = typeof session.customer === 'string' ? session.customer : session.customer?.id;
  if (!intent || intent.status !== 'succeeded' || !pm || typeof pm === 'string' || !customer) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'The card was not saved yet');
  }
  await storeCard(owner!, customer, pm);
  return getSavedCard(owner!);
};

export const getSavedCard = async (userId: string) => {
  const user = await User.findById(userId).select('paymentProfile').lean();
  const p: any = (user as any)?.paymentProfile || {};
  if (!p.paymentMethodId) return null;
  return {
    provider: p.provider === 'paystack' ? 'paystack' : 'stripe',
    brand: p.cardBrand,
    last4: p.cardLast4,
    expMonth: p.cardExpMonth,
    expYear: p.cardExpYear,
    savedAt: p.savedAt,
  };
};

export const removeSavedCard = async (userId: string) => {
  const user = await User.findById(userId).select('paymentProfile').lean();
  const pmId = (user as any)?.paymentProfile?.paymentMethodId;
  if (pmId && !String(pmId).startsWith('paystack:')) {
    try {
      await stripe.paymentMethods.detach(pmId);
    } catch (error: any) {
      logger.warn(`[Recurring] Could not detach card: ${error?.message || error}`);
    }
  }
  await User.updateOne(
    { _id: userId },
    {
      $set: {
        'paymentProfile.paymentMethodId': null,
        'paymentProfile.cardBrand': null,
        'paymentProfile.cardLast4': null,
        'paymentProfile.cardExpMonth': null,
        'paymentProfile.cardExpYear': null,
        'paymentProfile.savedAt': null,
        'paymentProfile.provider': 'stripe',
        'paymentProfile.paystackAuthorizationCode': null,
      },
    },
  );
};

/**
 * Charges the customer's saved card for one visit. The money goes into escrow
 * exactly like a Checkout payment and is released after the customer approves
 * the work. Returns an error message when the card could not be charged.
 */
export const chargeSavedCard = async (bookingId: string): Promise<string | null> => {
  const booking = await Booking.findById(bookingId).populate('job', 'title');
  if (!booking) return 'Booking not found';
  if (booking.paymentStatus !== BOOKING_PAYMENT_STATUSES.UNPAID) return null;

  const user = await User.findById(booking.customer).select('paymentProfile').lean();
  const profile: any = (user as any)?.paymentProfile || {};
  if (profile.provider === 'paystack') return PaystackServices.chargeSavedCard(booking, profile);
  if (!profile.stripeCustomerId || !profile.paymentMethodId) return 'No saved card';

  try {
    const pi = await stripe.paymentIntents.create(
      {
        amount: Math.round(payable(booking) * 100),
        currency: await SettingsServices.getCheckoutCurrency(),
        customer: profile.stripeCustomerId,
        payment_method: profile.paymentMethodId,
        off_session: true,
        confirm: true,
        description: `Booking #${booking.bookingNumber} - ${(booking.job as any)?.title || 'Service'} (recurring)`,
        metadata: {
          type: 'BOOKING_ESCROW_PAYMENT',
          bookingId: String(booking._id),
          bookingNumber: booking.bookingNumber,
          recurringPlan: String((booking as any).recurringPlan || ''),
        },
      },
      { idempotencyKey: `recurring-${booking._id}` },
    );
    if (pi.status !== 'succeeded') return `Payment needs attention (${pi.status})`;

    await Booking.updateOne({ _id: booking._id }, { $set: { paymentSource: 'AUTO' } });
    await handleBookingPayment({
      id: pi.id,
      payment_intent: pi.id,
      amount_total: pi.amount,
      payment_method_types: ['card'],
      metadata: { type: 'BOOKING_ESCROW_PAYMENT', bookingId: String(booking._id) },
    } as unknown as Stripe.Checkout.Session);
    return null;
  } catch (error: any) {
    logger.warn(`[Recurring] Auto-pay failed for #${booking.bookingNumber}: ${error?.message || error}`);
    return error?.raw?.message || error?.message || 'The card was declined';
  }
};

export const RecurringPayments = {
  ensureStripeCustomer,
  checkoutCustomerParams,
  saveCardFromPaymentIntent,
  createCardSetupSession,
  saveCardFromSetupSession,
  getSavedCard,
  removeSavedCard,
  chargeSavedCard,
};
