import { StatusCodes } from 'http-status-codes';
import config from '../../../config';
import ApiError from '../../../errors/ApiError';
import { logger } from '../../../shared/logger';
import {
  fromPesewas,
  newReference,
  PAYSTACK_CURRENCY,
  paystack,
  PaystackBank,
  PaystackInterval,
  PaystackTransaction,
  readMetadata,
  toPesewas,
} from '../../../helpers/paystack';
import { handleBookingPayment } from '../../../handlers/handleBookingPayment';
import { handleMembershipCheckout } from '../../../handlers/handleMembershipCheckout';
import { Booking } from '../booking/booking.model';
import { BOOKING_PAYMENT_STATUSES } from '../booking/booking.constants';
import { Job } from '../job/job.model';
import { User } from '../user/user.model';
import { Membership } from '../membership/membership.model';
import { Subscription } from '../subscription/subscription.model';
import { Transaction } from '../transaction/transaction.model';

/**
 * Paystack payments (Ghana: mobile money and cards, always in GHS).
 *
 * Every payment starts on Paystack's hosted checkout. When it finishes we
 * never trust the browser or the webhook body alone: the transaction is
 * re-read from Paystack (GET /transaction/verify) and only then applied.
 * Applying is idempotent, so the webhook and the return page can both run it.
 */

/** Pay this much to save a card for auto-pay; refunded straight away. */
const CARD_CHECK_PESEWAS = 100; // GH₵ 1

const money = (value: number) => Number((Number(value) || 0).toFixed(2));
const payable = (booking: { totalAmount: number; amountPayable?: number | null; discountAmount?: number | null }) =>
  typeof booking.amountPayable === 'number'
    ? booking.amountPayable
    : money(booking.totalAmount - (booking.discountAmount || 0));

const returnUrl = (query: string) => `${config.frontend_url}/payment/success?${query}&provider=paystack`;

const emailFor = (user: { email?: string | null } | null | undefined) => {
  const email = user?.email?.trim();
  if (!email) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Add an email address to your account to pay with Paystack.');
  }
  return email;
};

/* ---------------------------------------------------------------- booking */

/**
 * Paystack checkout for a booking's escrow payment. Called after rewards
 * were applied, with the booking document. Recurring jobs keep the card
 * (when the customer pays by card) for the next visits.
 */
const startBookingCheckout = async (
  booking: any,
  customer: { _id?: unknown; email?: string | null } | null,
  saveCard: boolean,
) => {
  const reference = newReference('bk');
  const amount = toPesewas(payable(booking));
  const init = await paystack.initialize({
    email: emailFor(customer),
    amount,
    reference,
    callback_url: returnUrl(`bookingId=${booking._id}`),
    channels: ['mobile_money', 'card'],
    metadata: {
      type: 'BOOKING_ESCROW_PAYMENT',
      bookingId: String(booking._id),
      bookingNumber: String(booking.bookingNumber || ''),
      customerId: String(booking.customer?._id || booking.customer),
      saveCard: saveCard ? '1' : '0',
    },
  });

  await Booking.updateOne(
    { _id: booking._id },
    { $set: { paymentProvider: 'paystack', paystackReference: reference } },
  );

  return {
    provider: 'paystack' as const,
    checkoutUrl: init.authorization_url,
    // Same field the Stripe flow returns, so clients can treat both alike.
    sessionId: reference,
    reference,
  };
};

const isRecurringBooking = async (booking: any) => {
  if (booking.recurringPlan) return true;
  return Boolean(await Job.exists({ _id: booking.job, 'recurrence.frequency': { $exists: true } }));
};

/** Keep a reusable card from a Paystack payment for auto-pay. */
const storeAuthorization = async (userId: string, tx: PaystackTransaction) => {
  const auth = tx.authorization;
  if (!auth?.authorization_code || !auth.reusable || (auth.channel && auth.channel !== 'card')) return false;
  await User.updateOne(
    { _id: userId },
    {
      $set: {
        'paymentProfile.provider': 'paystack',
        // getSavedCard() looks at paymentMethodId to know a card is on file.
        'paymentProfile.paymentMethodId': `paystack:${auth.signature || auth.authorization_code}`,
        'paymentProfile.paystackAuthorizationCode': auth.authorization_code,
        'paymentProfile.paystackEmail': tx.customer?.email || null,
        'paymentProfile.paystackCustomerCode': tx.customer?.customer_code || null,
        'paymentProfile.cardBrand': auth.brand || auth.card_type || null,
        'paymentProfile.cardLast4': auth.last4 || null,
        'paymentProfile.cardExpMonth': Number(auth.exp_month) || null,
        'paymentProfile.cardExpYear': Number(auth.exp_year) || null,
        'paymentProfile.savedAt': new Date(),
      },
    },
  );
  return true;
};

const applyBookingPayment = async (tx: PaystackTransaction, meta: Record<string, string>) => {
  const booking: any = await Booking.findById(meta.bookingId).lean();
  if (!booking) {
    logger.warn(`[Paystack] Booking ${meta.bookingId} for ${tx.reference} not found`);
    return;
  }
  const expected = toPesewas(payable(booking));
  if (tx.currency !== PAYSTACK_CURRENCY || tx.amount + 1 < expected) {
    // Paid less than the booking costs now (e.g. a stale checkout): don't release escrow on it.
    logger.error(
      `[Paystack] ${tx.reference} paid ${tx.currency} ${fromPesewas(tx.amount)} but booking #${booking.bookingNumber} needs ${fromPesewas(expected)}`,
    );
    return;
  }

  await handleBookingPayment({
    id: tx.reference,
    payment_intent: tx.reference,
    amount_total: tx.amount,
    payment_method_types: [tx.channel || 'card'],
    metadata: meta,
    provider: 'paystack',
  });

  if (meta.saveCard === '1' && booking.paymentSource !== 'AUTO' && (await isRecurringBooking(booking))) {
    try {
      await storeAuthorization(String(booking.customer), tx);
    } catch (error: any) {
      logger.warn(`[Paystack] Card was not saved: ${error?.message || error}`);
    }
  }
};

/* ------------------------------------------------------------ saved card */

/** Paystack page where the customer saves a card for auto-pay (GH₵ 1 check, refunded). */
const startCardSetup = async (userId: string) => {
  const user = await User.findById(userId).select('email').lean();
  const reference = newReference('card');
  const init = await paystack.initialize({
    email: emailFor(user),
    amount: CARD_CHECK_PESEWAS,
    reference,
    callback_url: returnUrl('type=card'),
    channels: ['card'],
    metadata: { type: 'SAVE_CARD', userId },
  });
  return { provider: 'paystack' as const, checkoutUrl: init.authorization_url, sessionId: reference, reference };
};

const refundCardCheck = async (reference: string) => {
  try {
    await paystack.refund({ transaction: reference, merchant_note: 'Card check for Nutsumo auto-pay' });
  } catch (error: any) {
    // Already refunded (webhook and return page both ran) or Paystack busy: log only.
    logger.warn(`[Paystack] Card check ${reference} was not refunded: ${error?.message || error}`);
  }
};

/**
 * Charges a saved Paystack card for one recurring visit. Returns an error
 * message, or null when it was paid (or is already being processed).
 */
const chargeSavedCard = async (booking: any, profile: any): Promise<string | null> => {
  if (!profile?.paystackAuthorizationCode || !profile?.paystackEmail) return 'No saved card';
  // One attempt per booking per day; Paystack refuses a repeated reference.
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const reference = `nts-auto-${booking._id}-${day}`;
  const meta = {
    type: 'BOOKING_ESCROW_PAYMENT',
    bookingId: String(booking._id),
    bookingNumber: String(booking.bookingNumber || ''),
    customerId: String(booking.customer),
    recurringPlan: String(booking.recurringPlan || ''),
  };
  try {
    const tx = await paystack.chargeAuthorization({
      email: profile.paystackEmail,
      amount: toPesewas(payable(booking)),
      authorization_code: profile.paystackAuthorizationCode,
      reference,
      metadata: meta,
    });
    if (tx.status === 'success') {
      await Booking.updateOne({ _id: booking._id }, { $set: { paymentSource: 'AUTO' } });
      await applyBookingPayment({ ...tx, reference: tx.reference || reference }, meta);
      return null;
    }
    if (tx.status === 'pending' || tx.status === 'ongoing' || tx.status === 'processing') {
      await Booking.updateOne({ _id: booking._id }, { $set: { paymentSource: 'AUTO' } });
      return null; // charge.success webhook finishes it
    }
    return tx.gateway_response || `The card was not charged (${tx.status})`;
  } catch (error: any) {
    logger.warn(`[Paystack] Auto-pay failed for #${booking.bookingNumber}: ${error?.message || error}`);
    return error?.message || 'The card was declined';
  }
};

/* ------------------------------------------------------------- membership */

/** Paystack billing periods have no "every N": only these line up with ours. */
const planInterval = (recurring?: string, every = 1): PaystackInterval | null => {
  const n = Number(every) || 1;
  if (recurring === 'week' && n === 1) return 'weekly';
  if (recurring === 'month' && n === 1) return 'monthly';
  if (recurring === 'month' && n === 6) return 'biannually';
  if (recurring === 'year' && n === 1) return 'annually';
  return null;
};

const ensurePlan = async (membership: any) => {
  const interval = planInterval(membership.recurring, membership.interval);
  if (!interval) {
    throw new ApiError(
      StatusCodes.BAD_REQUEST,
      "This plan's billing period can't be paid with Paystack. Please pay by card through Stripe.",
    );
  }
  const amount = toPesewas(membership.price);
  const key = `${amount}:${interval}`;
  if (membership.paystackPlanCode && membership.paystackPlanKey === key) return membership.paystackPlanCode as string;
  const plan = await paystack.createPlan({
    name: `Nutsumo ${membership.name}`.slice(0, 100),
    amount,
    interval,
    description: membership.description ? String(membership.description).slice(0, 200) : undefined,
  });
  await Membership.updateOne({ _id: membership._id }, { $set: { paystackPlanCode: plan.plan_code, paystackPlanKey: key } });
  return plan.plan_code;
};

/**
 * Paystack checkout for a membership. Paid plans subscribe on the plan
 * straight away. Trials take a GH₵ 1 card check (refunded) and start billing
 * when the trial ends.
 */
const startMembershipCheckout = async (params: {
  user: { id: string; email?: string };
  membership: any;
  autoRenew: boolean;
  trial: boolean;
}) => {
  const { user, membership, autoRenew, trial } = params;
  const account = await User.findById(user.id).select('email').lean();
  const planCode = await ensurePlan(membership);
  const reference = newReference(trial ? 'trial' : 'plan');
  const metadata = {
    type: trial ? 'MEMBERSHIP_TRIAL' : 'MEMBERSHIP',
    userId: user.id,
    membershipId: String(membership._id),
    autoRenew: String(autoRenew),
    planCode,
  };
  const init = await paystack.initialize({
    email: emailFor(account || user),
    amount: trial ? CARD_CHECK_PESEWAS : toPesewas(membership.price),
    reference,
    callback_url: returnUrl('type=membership'),
    channels: ['card'],
    metadata,
    ...(trial ? {} : { plan: planCode }),
  });
  return init.authorization_url;
};

const applyMembership = async (tx: PaystackTransaction, meta: Record<string, string>, trial: boolean) => {
  const membership: any = await Membership.findById(meta.membershipId).lean();
  if (!membership) return;
  const autoRenew = meta.autoRenew !== 'false';

  await handleMembershipCheckout(
    { id: tx.reference, subscription: tx.reference, metadata: meta },
    { isTrial: trial, planCode: meta.planCode || null },
  );
  if (!trial) return; // Paystack made the subscription; its webhook links it.

  await refundCardCheck(tx.reference);
  if (!autoRenew) return; // trial only, nothing to bill afterwards
  const record = await Subscription.findOne({ trxId: tx.reference });
  const customer = tx.customer?.customer_code || tx.customer?.email;
  if (!record || record.paystackSubscriptionCode || !customer || !tx.authorization?.authorization_code) return;
  try {
    const created = await paystack.createSubscription({
      customer,
      plan: meta.planCode,
      authorization: tx.authorization.authorization_code,
      start_date: (record.trial_end_date || record.end_date || new Date()).toISOString(),
    });
    record.paystackSubscriptionCode = created.subscription_code || null;
    record.paystackEmailToken = created.email_token || null;
    await record.save();
  } catch (error: any) {
    logger.error(`[Paystack] Trial subscription for ${meta.userId} was not scheduled: ${error?.message || error}`);
  }
};

/**
 * Bring our Subscription in line with Paystack's subscription (status and
 * next payment date). Links a new Paystack subscription to the record made
 * at checkout, and stops billing when the member turned auto-renew off.
 */
const syncSubscription = async (code: string) => {
  const sub = await paystack.fetchSubscription(code);
  let record = await Subscription.findOne({ paystackSubscriptionCode: code });
  if (!record) {
    const email = sub.customer?.email;
    const planCode = sub.plan?.plan_code;
    const user = email ? await User.findOne({ email }).select('_id').lean() : null;
    if (!user || !planCode) return;
    record = await Subscription.findOne({
      user: user._id,
      paymentProvider: 'paystack',
      paystackPlanCode: planCode,
      paystackSubscriptionCode: null,
    }).sort({ createdAt: -1 });
    if (!record) return;
    record.paystackSubscriptionCode = code;
  }
  if (sub.email_token) record.paystackEmailToken = sub.email_token;

  const wantsToStop = !record.auto_renew || record.status === 'cancel-pending' || record.status === 'cancel';
  if (sub.status === 'active' && wantsToStop && record.paystackEmailToken) {
    try {
      await paystack.disableSubscription({ code, token: record.paystackEmailToken });
    } catch (error: any) {
      logger.warn(`[Paystack] Could not stop renewal of ${code}: ${error?.message || error}`);
    }
  } else if (sub.status === 'active' && record.status === 'active' && sub.next_payment_date) {
    // Renewed: access runs to the next billing date.
    const next = new Date(sub.next_payment_date);
    if (!record.end_date || next > record.end_date) record.end_date = next;
  } else if ((sub.status === 'cancelled' || sub.status === 'completed' || sub.status === 'non-renewing') && record.status === 'active') {
    // Stopped on Paystack's side: keep access until the paid period ends.
    record.status = 'cancel-pending';
    record.auto_renew = false;
  }
  await record.save();
};

/** Stop a Paystack membership from renewing (cancel and cancel-at-period-end both do this). */
const cancelSubscription = async (record: { paystackSubscriptionCode?: string | null; paystackEmailToken?: string | null }) => {
  if (!record.paystackSubscriptionCode || !record.paystackEmailToken) return;
  await paystack.disableSubscription({ code: record.paystackSubscriptionCode, token: record.paystackEmailToken });
};

/* --------------------------------------------------------- apply & verify */

/** Apply a successful Paystack transaction (idempotent). */
const applyTransaction = async (tx: PaystackTransaction) => {
  if (tx.status !== 'success') return;
  const meta = readMetadata(tx.metadata);
  switch (meta.type) {
    case 'BOOKING_ESCROW_PAYMENT':
      await applyBookingPayment(tx, meta);
      break;
    case 'SAVE_CARD':
      if (meta.userId && (await storeAuthorization(meta.userId, tx))) {
        await refundCardCheck(tx.reference);
      } else if (meta.userId) {
        await refundCardCheck(tx.reference);
        logger.warn(`[Paystack] ${tx.reference}: this card can't be charged automatically`);
      }
      break;
    case 'MEMBERSHIP':
    case 'MEMBERSHIP_TRIAL':
      if (!(await Transaction.exists({ transaction_id: tx.reference }))) {
        await applyMembership(tx, meta, meta.type === 'MEMBERSHIP_TRIAL');
      }
      break;
    default:
      // Membership renewals have no metadata of ours; the subscription events handle them.
      break;
  }
};

/**
 * The return page (website or app) after Paystack checkout. Re-reads the
 * transaction from Paystack, applies it, and says what it was for.
 */
const verifyForUser = async (reference: string, userId: string) => {
  if (!reference || !/^[\w.=-]{6,100}$/.test(reference)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Invalid payment reference');
  }
  const tx = await paystack.verify(reference);
  const meta = readMetadata(tx.metadata);
  const owner = meta.customerId || meta.userId;
  if (owner && owner !== userId) {
    throw new ApiError(StatusCodes.FORBIDDEN, 'This payment belongs to another account');
  }
  await applyTransaction(tx);

  let card = null;
  if (meta.type === 'SAVE_CARD') {
    const user: any = await User.findById(userId).select('paymentProfile').lean();
    const p = user?.paymentProfile || {};
    card = p.provider === 'paystack' && p.paymentMethodId
      ? { brand: p.cardBrand, last4: p.cardLast4, expMonth: p.cardExpMonth, expYear: p.cardExpYear, savedAt: p.savedAt }
      : null;
  }
  const booking = meta.bookingId
    ? await Booking.findById(meta.bookingId).select('paymentStatus status bookingNumber').lean()
    : null;

  return {
    reference: tx.reference,
    status: tx.status, // 'success' | 'failed' | 'abandoned' | ...
    message: tx.gateway_response || '',
    type: meta.type || null,
    bookingId: meta.bookingId || null,
    paid: tx.status === 'success',
    escrowHeld: booking ? booking.paymentStatus !== BOOKING_PAYMENT_STATUSES.UNPAID : undefined,
    card,
  };
};

/* ------------------------------------------------------------------ banks */

const bankCache: Partial<Record<'mobile_money' | 'ghipss', { at: number; banks: PaystackBank[] }>> = {};

/** Ghana banks or mobile money networks for payout forms. Cached for 6 hours. */
const listBanks = async (type: 'mobile_money' | 'ghipss') => {
  const cached = bankCache[type];
  if (cached && Date.now() - cached.at < 6 * 60 * 60 * 1000) return cached.banks;
  const banks = (await paystack.listBanks(type))
    .filter(b => b.active !== false)
    .map(b => ({ name: b.name, code: b.code, type: b.type }));
  bankCache[type] = { at: Date.now(), banks };
  return banks;
};

export const PaystackServices = {
  startBookingCheckout,
  startCardSetup,
  chargeSavedCard,
  startMembershipCheckout,
  planInterval,
  syncSubscription,
  cancelSubscription,
  applyTransaction,
  verifyForUser,
  listBanks,
};
