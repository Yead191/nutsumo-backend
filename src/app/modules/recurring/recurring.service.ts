import cluster from 'cluster';
import { Types } from 'mongoose';
import { StatusCodes } from 'http-status-codes';
import ApiError from '../../../errors/ApiError';
import { logger } from '../../../shared/logger';
import { RecurringPlan } from './recurring.model';
import { IRecurringPlan } from './recurring.interface';
import {
  FREQUENCY_LABEL,
  RECURRING_LEAD_TIME_MS,
  RECURRING_PLAN_STATUSES,
  RecurringFrequency,
} from './recurring.constants';
import {
  alignStart,
  firstOccurrenceAfter,
  nextOccurrence,
  ScheduleRule,
} from './recurring.schedule';
import { RecurringPayments } from './recurring.payment';
import { Booking } from '../booking/booking.model';
import {
  BOOKING_PAYMENT_STATUSES,
  BOOKING_STATUSES,
  calculatePlatformFees,
} from '../booking/booking.constants';
import { Job } from '../job/job.model';
import { JOB_STATUSES } from '../job/job.constants';
import { Quotation } from '../quotation/quotation.model';
import { QUOTATION_STATUSES } from '../quotation/quotation.constants';
import { User } from '../user/user.model';
import { USER_ROLES } from '../../../enums/user';
import { NotificationServices } from '../notification/notification.service';
import { SettingsServices } from '../settings/settings.service';

const DAY = 24 * 60 * 60 * 1000;

const generateBookingNumber = () => {
  const timestamp = Date.now().toString().slice(-6);
  const random = Math.floor(1000 + Math.random() * 9000);
  return `BK-${timestamp}-${random}`;
};

const ruleOf = (plan: Pick<IRecurringPlan, 'frequency' | 'intervalDays' | 'daysOfWeek'>): ScheduleRule => ({
  frequency: plan.frequency,
  intervalDays: plan.intervalDays,
  daysOfWeek: plan.daysOfWeek,
});

const dateLabel = (date?: Date | null) =>
  date
    ? new Date(date).toLocaleDateString('en-GB', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      })
    : '';

const scheduleLabel = (plan: Pick<IRecurringPlan, 'frequency' | 'intervalDays'>) =>
  plan.frequency === 'CUSTOM'
    ? `every ${plan.intervalDays || 7} days`
    : FREQUENCY_LABEL[plan.frequency].toLowerCase();

const notify = async (
  receiver: Types.ObjectId | string,
  title: string,
  message: string,
  refId: Types.ObjectId | string,
  path: string,
) => {
  try {
    await NotificationServices.createNotification({
      receiver: new Types.ObjectId(String(receiver)),
      title,
      message,
      refId: new Types.ObjectId(String(refId)),
      path,
      seen: false,
    } as any);
  } catch (error: any) {
    logger.warn(`[Recurring] Notification failed: ${error?.message || error}`);
  }
};

const planPath = (planId: unknown) => `/account/recurring/${planId}`;

const loadPlan = async (planId: string) => {
  if (!Types.ObjectId.isValid(planId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Invalid plan id');
  }
  const plan = await RecurringPlan.findById(planId);
  if (!plan) throw new ApiError(StatusCodes.NOT_FOUND, 'Recurring plan not found');
  return plan;
};

const assertCustomer = (plan: IRecurringPlan, userId: string) => {
  if (String(plan.customer) !== userId) {
    throw new ApiError(StatusCodes.FORBIDDEN, 'Only the customer can change this plan');
  }
};

const assertParty = (plan: IRecurringPlan, userId: string) => {
  if (String(plan.customer) !== userId && String(plan.artisan) !== userId) {
    throw new ApiError(StatusCodes.FORBIDDEN, 'You are not part of this plan');
  }
};

const startOfToday = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
};

/* ------------------------------------------------------------------ */
/* Visits                                                               */
/* ------------------------------------------------------------------ */

/**
 * Books one visit: a job copy for the same pro, an accepted quote at the
 * plan's price and a booking waiting for escrow payment. With auto-pay on,
 * the saved card is charged straight away (funds stay in escrow until the
 * customer approves the work).
 */
const createVisit = async (plan: any, scheduledFor: Date, occurrenceNumber: number) => {
  const fees = calculatePlatformFees(plan.amount, await SettingsServices.getFeeRates());

  const job = await Job.create({
    customer: plan.customer,
    title: plan.title,
    description: plan.description,
    location: plan.location,
    latitude: plan.latitude ?? null,
    longitude: plan.longitude ?? null,
    postCode: plan.postCode || '',
    category: plan.category || null,
    service: plan.service || null,
    customServiceName: plan.customServiceName || '',
    workMode: plan.workMode || 'ON_SITE',
    images: plan.images || [],
    budget: plan.amount,
    preferredDate: scheduledFor,
    status: JOB_STATUSES.BOOKED,
    selectedArtisan: plan.artisan,
    recurringPlan: plan._id,
  } as any);

  const quotation = await Quotation.create({
    job: job._id,
    customer: plan.customer,
    artisan: plan.artisan,
    proposedAmount: plan.amount,
    rateType: plan.rateType || 'FIXED',
    message: `Visit ${occurrenceNumber} of the ${scheduleLabel(plan)} plan "${plan.title}".`,
    status: QUOTATION_STATUSES.ACCEPTED,
    acceptedAt: new Date(),
  } as any);
  await Job.updateOne({ _id: job._id }, { $set: { selectedQuotation: quotation._id } });

  const booking = await Booking.create({
    bookingNumber: generateBookingNumber(),
    job: job._id,
    quotation: quotation._id,
    customer: plan.customer,
    artisan: plan.artisan,
    totalAmount: plan.amount,
    rateType: plan.rateType || 'FIXED',
    vatRate: 0,
    vatAmount: 0,
    nhilRate: fees.nhilRate,
    nhilAmount: fees.nhilAmount,
    getFundLevyRate: fees.getFundLevyRate,
    getFundLevyAmount: fees.getFundLevyAmount,
    statutoryLevyRate: fees.statutoryLevyRate,
    statutoryLevyAmount: fees.statutoryLevyAmount,
    platformServiceFeeRate: fees.platformServiceFeeRate,
    platformServiceFeeAmount: fees.platformServiceFeeAmount,
    platformCommissionRate: fees.platformCommissionRate,
    platformFee: fees.platformFee,
    artisanPayoutAmount: fees.artisanPayoutAmount,
    discountAmount: 0,
    amountPayable: plan.amount,
    status: BOOKING_STATUSES.AWAITING_PAYMENT,
    paymentStatus: BOOKING_PAYMENT_STATUSES.UNPAID,
    recurringPlan: plan._id,
    occurrenceNumber,
    scheduledFor,
    notes: plan.notes || '',
  } as any);

  await RecurringPlan.updateOne({ _id: plan._id }, { $set: { lastBooking: booking._id } });

  let paymentError: string | null = 'Auto-pay is off';
  if (plan.autoPay) {
    paymentError = await RecurringPayments.chargeSavedCard(String(booking._id));
    await RecurringPlan.updateOne(
      { _id: plan._id },
      { $set: { lastPaymentError: paymentError || '' } },
    );
  }

  const when = dateLabel(scheduledFor);
  if (plan.autoPay && !paymentError) {
    await notify(
      plan.customer,
      'Next visit booked and paid',
      `"${plan.title}" on ${when} is booked. Your saved card was charged and the money is held safely until you approve the work.`,
      booking._id,
      `/account/bookings/${booking._id}`,
    );
  } else if (plan.frequency === 'ONCE') {
    await notify(
      plan.customer,
      'Booked again!',
      `Your pro confirmed "${plan.title}" on ${when}. Pay securely in Nutsumo to lock it in.`,
      booking._id,
      `/account/bookings/${booking._id}`,
    );
  } else {
    await notify(
      plan.customer,
      plan.autoPay ? 'Payment needed for your next visit' : 'Your next visit is ready to pay',
      plan.autoPay
        ? `We couldn't charge your saved card for "${plan.title}" on ${when}${paymentError ? ` (${paymentError})` : ''}. Please pay in the app to keep the visit.`
        : `"${plan.title}" on ${when} is booked. Pay securely in Nutsumo to confirm it with your pro.`,
      booking._id,
      `/account/bookings/${booking._id}`,
    );
  }
  await notify(
    plan.artisan,
    'Recurring visit scheduled',
    `Visit ${occurrenceNumber} of "${plan.title}" is set for ${when}.${
      plan.autoPay && !paymentError ? ' Payment is already held in escrow.' : ' You will be told when the customer pays.'
    }`,
    booking._id,
    `/pro/jobs/${booking.job}`,
  );

  return booking;
};

/**
 * Takes the plan's next visit (only one worker can win, because nextRunAt
 * must still hold the value we read) and books it.
 */
const bookNextVisit = async (
  planId: Types.ObjectId | string,
  options: { now?: boolean } = {},
) => {
  const plan = await RecurringPlan.findById(planId);
  if (!plan || plan.status !== RECURRING_PLAN_STATUSES.ACTIVE || !plan.nextRunAt) return null;

  const due = plan.nextRunAt;
  // The scheduler only books visits inside the lead time; accepting a plan books the first one now.
  if (!options.now && due.getTime() > Date.now() + RECURRING_LEAD_TIME_MS) return null;
  if (plan.endDate && due.getTime() > new Date(plan.endDate).getTime() + DAY - 1) {
    await RecurringPlan.updateOne(
      { _id: plan._id, status: RECURRING_PLAN_STATUSES.ACTIVE },
      { $set: { status: RECURRING_PLAN_STATUSES.ENDED, nextRunAt: null } },
    );
    return null;
  }

  const following = nextOccurrence(due, ruleOf(plan));
  const ends =
    !following ||
    (plan.endDate && following.getTime() > new Date(plan.endDate).getTime() + DAY - 1);

  const claimed = await RecurringPlan.findOneAndUpdate(
    { _id: plan._id, status: RECURRING_PLAN_STATUSES.ACTIVE, nextRunAt: due },
    {
      $set: {
        nextRunAt: ends ? null : following,
        ...(ends ? { status: RECURRING_PLAN_STATUSES.ENDED } : {}),
      },
      $inc: { occurrences: 1 },
    },
    { new: true },
  );
  if (!claimed) return null;

  // A visit whose date passed without payment is dropped, so unpaid visits don't pile up.
  const stale = await Booking.find({
    recurringPlan: plan._id,
    status: BOOKING_STATUSES.AWAITING_PAYMENT,
    paymentStatus: BOOKING_PAYMENT_STATUSES.UNPAID,
    scheduledFor: { $lt: new Date(Date.now() - DAY) },
  }).select('_id job');
  if (stale.length) {
    await Booking.updateMany(
      { _id: { $in: stale.map(b => b._id) } },
      { $set: { status: BOOKING_STATUSES.CANCELLED, cancellationReason: 'Not paid before the visit date', cancelledAt: new Date() } },
    );
    await Job.updateMany({ _id: { $in: stale.map(b => b.job) } }, { $set: { status: JOB_STATUSES.CANCELLED } });
  }

  try {
    return await createVisit(claimed, due, claimed.occurrences);
  } catch (error: any) {
    logger.error(`[Recurring] Could not book visit for plan ${plan._id}: ${error?.message || error}`);
    // Give the visit back so the next run tries again.
    await RecurringPlan.updateOne(
      { _id: plan._id },
      {
        $set: { nextRunAt: due, status: RECURRING_PLAN_STATUSES.ACTIVE },
        $inc: { occurrences: -1 },
      },
    );
    throw error;
  }
};

/* ------------------------------------------------------------------ */
/* Creating plans                                                       */
/* ------------------------------------------------------------------ */

type SchedulePayload = {
  frequency: RecurringFrequency;
  intervalDays?: number | null;
  daysOfWeek?: number[];
  startDate?: Date | string | null;
  endDate?: Date | string | null;
};

const normaliseSchedule = (payload: SchedulePayload) => {
  const rule: ScheduleRule = {
    frequency: payload.frequency,
    intervalDays: payload.frequency === 'CUSTOM' ? Math.max(1, Number(payload.intervalDays) || 7) : null,
    daysOfWeek: payload.frequency === 'WEEKLY' ? [...new Set(payload.daysOfWeek || [])].sort() : [],
  };
  let start = payload.startDate ? new Date(payload.startDate) : new Date(Date.now() + DAY);
  if (Number.isNaN(start.getTime())) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Start date is not valid');
  }
  if (start.getTime() < startOfToday().getTime()) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Start date cannot be in the past');
  }
  start = alignStart(start, rule);
  const end = payload.endDate ? new Date(payload.endDate) : null;
  if (end && (Number.isNaN(end.getTime()) || end.getTime() < start.getTime())) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'End date must be after the start date');
  }
  return { ...rule, startDate: start, endDate: rule.frequency === 'ONCE' ? null : end };
};

/**
 * "Book again" (frequency ONCE) or a recurring arrangement with a pro the
 * customer has hired before. The pro accepts or declines first.
 */
const createFromBooking = async (
  customerId: string,
  payload: SchedulePayload & {
    bookingId: string;
    amount?: number;
    notes?: string;
    autoPay?: boolean;
    title?: string;
    description?: string;
  },
) => {
  const booking = await Booking.findById(payload.bookingId).populate('job');
  if (!booking) throw new ApiError(StatusCodes.NOT_FOUND, 'Booking not found');
  if (String(booking.customer) !== customerId) {
    throw new ApiError(StatusCodes.FORBIDDEN, 'You can only rebook your own bookings');
  }
  const job: any = booking.job;
  if (!job) throw new ApiError(StatusCodes.BAD_REQUEST, 'The original job is missing');

  const schedule = normaliseSchedule(payload);
  if (payload.autoPay && !(await RecurringPayments.getSavedCard(customerId))) {
    // The card is saved with the first payment; auto-pay starts from the next visit.
    logger.info(`[Recurring] Auto-pay requested before a card was saved (customer ${customerId})`);
  }

  const open = await RecurringPlan.findOne({
    customer: booking.customer,
    artisan: booking.artisan,
    originBooking: booking._id,
    status: RECURRING_PLAN_STATUSES.PENDING_PRO,
  });
  if (open) {
    throw new ApiError(
      StatusCodes.CONFLICT,
      'You already sent this request. Waiting for the pro to reply.',
    );
  }

  const plan = await RecurringPlan.create({
    customer: booking.customer,
    artisan: booking.artisan,
    originBooking: booking._id,
    originJob: job._id,
    title: (payload.title || job.title || 'Service').slice(0, 150),
    description: (payload.description || job.description || job.title || 'Service').slice(0, 5000),
    location: job.location || 'Location shared in chat',
    latitude: job.latitude ?? null,
    longitude: job.longitude ?? null,
    postCode: job.postCode || '',
    category: job.category || null,
    service: job.service || null,
    customServiceName: job.customServiceName || '',
    workMode: job.workMode || 'ON_SITE',
    images: job.images || [],
    amount: Number(payload.amount) > 0 ? Number(payload.amount) : booking.totalAmount,
    rateType: booking.rateType || 'FIXED',
    ...schedule,
    nextRunAt: schedule.startDate,
    status: RECURRING_PLAN_STATUSES.PENDING_PRO,
    autoPay: !!payload.autoPay && schedule.frequency !== 'ONCE',
    notes: payload.notes || '',
  });

  const customer = await User.findById(customerId).select('name');
  const once = schedule.frequency === 'ONCE';
  await notify(
    plan.artisan,
    once ? 'Book again request' : 'New recurring job request',
    once
      ? `${customer?.name || 'A past customer'} wants to book you again for "${plan.title}" on ${dateLabel(plan.startDate)}.`
      : `${customer?.name || 'A past customer'} wants you ${scheduleLabel(plan)} for "${plan.title}", starting ${dateLabel(plan.startDate)}.`,
    plan._id!,
    planPath(plan._id),
  );

  return plan;
};

/**
 * A job posted as recurring: when its first booking is paid, the plan starts
 * with the hired pro (they quoted knowing the job repeats).
 */
const startPlanFromJobBooking = async (booking: any) => {
  if (booking.recurringPlan) return null;
  const job: any = await Job.findById(booking.job).lean();
  const rec = job?.recurrence;
  if (!job || !rec?.frequency) return null;

  const existing = await RecurringPlan.findOne({ originJob: job._id });
  if (existing) return existing;

  const rule: ScheduleRule = {
    frequency: rec.frequency,
    intervalDays: rec.intervalDays,
    daysOfWeek: rec.daysOfWeek,
  };
  const first = alignStart(
    new Date(rec.startDate || job.preferredDate || booking.paidAt || Date.now()),
    rule,
  );
  let next = nextOccurrence(first, rule);
  // Paid after the schedule moved on: continue from the next date still ahead.
  if (next && next.getTime() < Date.now()) next = firstOccurrenceAfter(next, new Date(Date.now() + DAY), rule);
  if (next && rec.endDate && next.getTime() > new Date(rec.endDate).getTime() + DAY - 1) next = null;

  const plan = await RecurringPlan.create({
    customer: booking.customer,
    artisan: booking.artisan,
    originBooking: booking._id,
    originJob: job._id,
    title: job.title,
    description: job.description,
    location: job.location,
    latitude: job.latitude ?? null,
    longitude: job.longitude ?? null,
    postCode: job.postCode || '',
    category: job.category || null,
    service: job.service || null,
    customServiceName: job.customServiceName || '',
    workMode: job.workMode || 'ON_SITE',
    images: job.images || [],
    amount: booking.totalAmount,
    rateType: booking.rateType || 'FIXED',
    frequency: rec.frequency,
    intervalDays: rule.frequency === 'CUSTOM' ? rec.intervalDays || 7 : null,
    daysOfWeek: rec.daysOfWeek || [],
    startDate: first,
    endDate: rec.endDate || null,
    nextRunAt: next,
    status: next ? RECURRING_PLAN_STATUSES.ACTIVE : RECURRING_PLAN_STATUSES.ENDED,
    autoPay: !!rec.autoPay,
    occurrences: 1,
    lastBooking: booking._id,
    respondedAt: new Date(),
  });
  await Booking.updateOne(
    { _id: booking._id },
    { $set: { recurringPlan: plan._id, occurrenceNumber: 1, scheduledFor: first } },
  );
  await Job.updateOne({ _id: job._id }, { $set: { recurringPlan: plan._id } });

  const text = `"${plan.title}" now repeats ${scheduleLabel(plan)}${next ? `. Next visit: ${dateLabel(next)}` : ''}.`;
  await notify(plan.customer, 'Recurring plan started', text, plan._id!, planPath(plan._id));
  await notify(plan.artisan, 'Recurring plan started', text, plan._id!, planPath(plan._id));
  return plan;
};

/** Called after any booking payment lands in escrow (never throws). */
const afterBookingPaid = async (bookingId: string, paymentIntentId?: string) => {
  try {
    const booking: any = await Booking.findById(bookingId).lean();
    if (!booking) return;
    const job: any = await Job.findById(booking.job).select('recurrence').lean();
    const isRecurring = !!booking.recurringPlan || !!job?.recurrence?.frequency;
    if (!isRecurring) return;

    if (paymentIntentId && booking.paymentSource !== 'AUTO') {
      try {
        await RecurringPayments.saveCardFromPaymentIntent(String(booking.customer), paymentIntentId);
      } catch (error: any) {
        logger.warn(`[Recurring] Card was not saved: ${error?.message || error}`);
      }
    }
    if (!booking.recurringPlan) await startPlanFromJobBooking(booking);
    else {
      await RecurringPlan.updateOne(
        { _id: booking.recurringPlan, lastBooking: booking._id },
        { $set: { lastPaymentError: '' } },
      );
    }
  } catch (error: any) {
    logger.warn(`[Recurring] afterBookingPaid failed: ${error?.message || error}`);
  }
};

/* ------------------------------------------------------------------ */
/* Reading                                                              */
/* ------------------------------------------------------------------ */

const userSelect = 'name image profileImage email phone';

const getMyPlans = async (userId: string, role: string, query: Record<string, unknown>) => {
  const filter: Record<string, unknown> =
    role === USER_ROLES.ARTISAN ? { artisan: userId } : { customer: userId };
  if (typeof query.status === 'string' && query.status) {
    filter.status = { $in: query.status.split(',') };
  }
  const plans = await RecurringPlan.find(filter)
    .sort({ updatedAt: -1 })
    .limit(Math.min(Number(query.limit) || 50, 100))
    .populate('customer', userSelect)
    .populate('artisan', userSelect)
    .populate('category', 'name image icon')
    .populate('lastBooking', 'bookingNumber status paymentStatus scheduledFor occurrenceNumber')
    .lean();
  return plans;
};

const getPlan = async (planId: string, userId: string, role: string) => {
  const plan: any = await RecurringPlan.findById(planId)
    .populate('customer', userSelect)
    .populate('artisan', userSelect)
    .populate('category', 'name image icon')
    .lean();
  if (!plan) throw new ApiError(StatusCodes.NOT_FOUND, 'Recurring plan not found');
  const admin = role === USER_ROLES.ADMIN || role === USER_ROLES.SUPER_ADMIN;
  if (
    !admin &&
    String(plan.customer?._id) !== userId &&
    String(plan.artisan?._id) !== userId
  ) {
    throw new ApiError(StatusCodes.FORBIDDEN, 'You are not part of this plan');
  }
  const visits = await Booking.find({ recurringPlan: plan._id })
    .select('bookingNumber status paymentStatus paymentSource scheduledFor occurrenceNumber totalAmount amountPayable paidAt createdAt job')
    .sort({ createdAt: -1 })
    .limit(60)
    .lean();
  const card = String(plan.customer?._id) === userId ? await RecurringPayments.getSavedCard(userId) : null;
  return { ...plan, visits, savedCard: card };
};

/* ------------------------------------------------------------------ */
/* Managing                                                             */
/* ------------------------------------------------------------------ */

const respond = async (planId: string, artisanId: string, accept: boolean, reason?: string) => {
  const plan = await loadPlan(planId);
  if (String(plan.artisan) !== artisanId) {
    throw new ApiError(StatusCodes.FORBIDDEN, 'This request was sent to another pro');
  }
  if (plan.status !== RECURRING_PLAN_STATUSES.PENDING_PRO) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'You already replied to this request');
  }
  const artisan = await User.findById(artisanId).select('name');

  if (!accept) {
    plan.status = RECURRING_PLAN_STATUSES.DECLINED;
    plan.declineReason = reason || '';
    plan.respondedAt = new Date();
    plan.nextRunAt = null;
    await plan.save();
    await notify(
      plan.customer,
      'Request declined',
      `${artisan?.name || 'The pro'} can't take "${plan.title}"${reason ? `: ${reason}` : ''}. You can post it as a job to get other quotes.`,
      plan._id!,
      planPath(plan._id),
    );
    return plan;
  }

  // Start date passed while waiting: move it to the first visit still ahead.
  const today = startOfToday();
  if (plan.nextRunAt && plan.nextRunAt.getTime() < today.getTime()) {
    plan.nextRunAt =
      plan.frequency === 'ONCE' ? today : firstOccurrenceAfter(plan.startDate, today, ruleOf(plan));
  }
  plan.status = RECURRING_PLAN_STATUSES.ACTIVE;
  plan.respondedAt = new Date();
  await plan.save();

  // One-off "Book again" requests get a single "Booked again!" message from createVisit.
  if (plan.frequency !== 'ONCE') {
    await notify(
      plan.customer,
      'Recurring plan accepted',
      `${artisan?.name || 'Your pro'} accepted "${plan.title}" ${scheduleLabel(plan)}. Your first visit is booked.`,
      plan._id!,
      planPath(plan._id),
    );
  }

  // The first visit is booked now so the customer can pay for it right away.
  await bookNextVisit(plan._id!, { now: true });
  return RecurringPlan.findById(plan._id);
};

const pause = async (planId: string, userId: string) => {
  const plan = await loadPlan(planId);
  assertCustomer(plan, userId);
  if (plan.status !== RECURRING_PLAN_STATUSES.ACTIVE) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Only active plans can be paused');
  }
  plan.status = RECURRING_PLAN_STATUSES.PAUSED;
  plan.pausedAt = new Date();
  await plan.save();
  await notify(plan.artisan, 'Recurring plan paused', `The customer paused "${plan.title}". No new visits will be booked until they resume.`, plan._id!, planPath(plan._id));
  return plan;
};

const resume = async (planId: string, userId: string) => {
  const plan = await loadPlan(planId);
  assertCustomer(plan, userId);
  if (plan.status !== RECURRING_PLAN_STATUSES.PAUSED) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Only paused plans can be resumed');
  }
  const today = startOfToday();
  const next =
    plan.nextRunAt && plan.nextRunAt.getTime() >= today.getTime()
      ? plan.nextRunAt
      : firstOccurrenceAfter(plan.nextRunAt || plan.startDate, today, ruleOf(plan));
  if (!next || (plan.endDate && next.getTime() > new Date(plan.endDate).getTime() + DAY - 1)) {
    plan.status = RECURRING_PLAN_STATUSES.ENDED;
    plan.nextRunAt = null;
  } else {
    plan.status = RECURRING_PLAN_STATUSES.ACTIVE;
    plan.nextRunAt = next;
  }
  plan.pausedAt = null;
  await plan.save();
  await notify(plan.artisan, 'Recurring plan resumed', `"${plan.title}" is back on${plan.nextRunAt ? `. Next visit: ${dateLabel(plan.nextRunAt)}` : ''}.`, plan._id!, planPath(plan._id));
  return plan;
};

const skipNext = async (planId: string, userId: string) => {
  const plan = await loadPlan(planId);
  assertCustomer(plan, userId);
  if (plan.status !== RECURRING_PLAN_STATUSES.ACTIVE || !plan.nextRunAt) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'There is no upcoming visit to skip');
  }
  const skipped = plan.nextRunAt;
  const next = nextOccurrence(skipped, ruleOf(plan));
  if (!next || (plan.endDate && next.getTime() > new Date(plan.endDate).getTime() + DAY - 1)) {
    plan.status = RECURRING_PLAN_STATUSES.ENDED;
    plan.nextRunAt = null;
  } else plan.nextRunAt = next;
  await plan.save();
  await notify(plan.artisan, 'Visit skipped', `The customer skipped the ${dateLabel(skipped)} visit of "${plan.title}".${plan.nextRunAt ? ` Next visit: ${dateLabel(plan.nextRunAt)}.` : ''}`, plan._id!, planPath(plan._id));
  return plan;
};

const reschedule = async (
  planId: string,
  userId: string,
  payload: Partial<SchedulePayload> & { nextDate?: Date | string; amount?: number; notes?: string },
) => {
  const plan = await loadPlan(planId);
  assertCustomer(plan, userId);
  const editable: string[] = [
    RECURRING_PLAN_STATUSES.ACTIVE,
    RECURRING_PLAN_STATUSES.PAUSED,
    RECURRING_PLAN_STATUSES.PENDING_PRO,
  ];
  if (!editable.includes(plan.status)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'This plan can no longer be changed');
  }
  if (payload.frequency && payload.frequency !== 'ONCE') {
    plan.frequency = payload.frequency;
    plan.intervalDays = payload.frequency === 'CUSTOM' ? Math.max(1, Number(payload.intervalDays) || 7) : null;
    plan.daysOfWeek = payload.frequency === 'WEEKLY' ? [...new Set(payload.daysOfWeek || [])].sort() : [];
  }
  if (payload.nextDate) {
    const next = new Date(payload.nextDate);
    if (Number.isNaN(next.getTime()) || next.getTime() < startOfToday().getTime()) {
      throw new ApiError(StatusCodes.BAD_REQUEST, 'Pick a date from today on');
    }
    plan.nextRunAt = alignStart(next, ruleOf(plan));
    if (plan.status === RECURRING_PLAN_STATUSES.PENDING_PRO) plan.startDate = plan.nextRunAt;
  }
  if (payload.endDate !== undefined) {
    plan.endDate = payload.endDate ? new Date(payload.endDate) : null;
  }
  if (typeof payload.notes === 'string') plan.notes = payload.notes;
  // A new price needs the pro to agree again.
  if (Number(payload.amount) > 0 && Number(payload.amount) !== plan.amount) {
    plan.amount = Number(payload.amount);
    if (plan.status === RECURRING_PLAN_STATUSES.ACTIVE) plan.status = RECURRING_PLAN_STATUSES.PENDING_PRO;
  }
  await plan.save();
  await notify(
    plan.artisan,
    plan.status === RECURRING_PLAN_STATUSES.PENDING_PRO ? 'Recurring plan changed: please review' : 'Recurring plan rescheduled',
    `"${plan.title}" is now ${scheduleLabel(plan)}${plan.nextRunAt ? `, next visit ${dateLabel(plan.nextRunAt)}` : ''}.`,
    plan._id!,
    planPath(plan._id),
  );
  return plan;
};

const cancel = async (
  planId: string,
  userId: string,
  reason?: string,
  options: { byAdmin?: boolean } = {},
) => {
  const plan = await loadPlan(planId);
  if (!options.byAdmin) assertParty(plan, userId);
  const closed: string[] = [
    RECURRING_PLAN_STATUSES.CANCELLED,
    RECURRING_PLAN_STATUSES.DECLINED,
    RECURRING_PLAN_STATUSES.ENDED,
  ];
  if (closed.includes(plan.status)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'This plan is already closed');
  }
  plan.status = RECURRING_PLAN_STATUSES.CANCELLED;
  plan.cancelledAt = new Date();
  plan.cancelledBy = new Types.ObjectId(userId);
  plan.cancelReason = reason || '';
  plan.nextRunAt = null;
  await plan.save();

  // Unpaid visits that were already booked go too; paid ones stay protected
  // and follow the normal booking cancellation and refund rules.
  const unpaid = await Booking.find({
    recurringPlan: plan._id,
    status: BOOKING_STATUSES.AWAITING_PAYMENT,
    paymentStatus: BOOKING_PAYMENT_STATUSES.UNPAID,
  }).select('_id job');
  if (unpaid.length) {
    await Booking.updateMany(
      { _id: { $in: unpaid.map(b => b._id) } },
      { $set: { status: BOOKING_STATUSES.CANCELLED, cancellationReason: 'Recurring plan cancelled', cancelledAt: new Date() } },
    );
    await Job.updateMany(
      { _id: { $in: unpaid.map(b => b.job) } },
      { $set: { status: JOB_STATUSES.CANCELLED } },
    );
  }

  if (options.byAdmin) {
    const message = `Nutsumo support cancelled "${plan.title}"${reason ? `: ${reason}` : ''}. No more visits will be booked. Visits already paid for are still protected.`;
    await notify(plan.customer, 'Recurring plan cancelled', message, plan._id!, planPath(plan._id));
    await notify(plan.artisan, 'Recurring plan cancelled', message, plan._id!, planPath(plan._id));
    return plan;
  }

  const byCustomer = String(plan.customer) === userId;
  await notify(
    byCustomer ? plan.artisan : plan.customer,
    'Recurring plan cancelled',
    `${byCustomer ? 'The customer' : 'Your pro'} cancelled "${plan.title}"${reason ? `: ${reason}` : ''}. Visits already paid for are still protected.`,
    plan._id!,
    planPath(plan._id),
  );
  return plan;
};

const setAutoPay = async (planId: string, userId: string, autoPay: boolean) => {
  const plan = await loadPlan(planId);
  assertCustomer(plan, userId);
  if (autoPay && !(await RecurringPayments.getSavedCard(userId))) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Save a card first to turn on automatic payments');
  }
  plan.autoPay = autoPay;
  await plan.save();

  // Turning it on pays a visit that is already waiting.
  if (autoPay && plan.lastBooking) {
    const waiting = await Booking.findOne({
      _id: plan.lastBooking,
      paymentStatus: BOOKING_PAYMENT_STATUSES.UNPAID,
      status: BOOKING_STATUSES.AWAITING_PAYMENT,
    }).select('_id');
    if (waiting) {
      const error = await RecurringPayments.chargeSavedCard(String(waiting._id));
      await RecurringPlan.updateOne({ _id: plan._id }, { $set: { lastPaymentError: error || '' } });
    }
  }
  return RecurringPlan.findById(plan._id);
};

/* ------------------------------------------------------------------ */
/* Scheduler                                                            */
/* ------------------------------------------------------------------ */

/** Books every visit due within the lead time. */
const runDue = async () => {
  const horizon = new Date(Date.now() + RECURRING_LEAD_TIME_MS);
  const due = await RecurringPlan.find({
    status: RECURRING_PLAN_STATUSES.ACTIVE,
    nextRunAt: { $ne: null, $lte: horizon },
  })
    .select('_id')
    .limit(200)
    .lean();
  let booked = 0;
  for (const { _id } of due) {
    try {
      if (await bookNextVisit(_id)) booked++;
    } catch {
      // logged in bookNextVisit; the next run retries
    }
  }
  if (booked) logger.info(`[Recurring] Booked ${booked} upcoming visit(s)`);
  return booked;
};

let schedulerStarted = false;
/** Every 15 minutes, on the first worker only. */
const startScheduler = () => {
  if (schedulerStarted) return;
  if (cluster.worker && cluster.worker.id !== 1) return;
  schedulerStarted = true;
  const run = () =>
    runDue().catch(error => logger.warn(`[Recurring] Scheduler failed: ${error?.message || error}`));
  setTimeout(run, 45 * 1000);
  setInterval(run, 15 * 60 * 1000).unref?.();
};

/* ------------------------------------------------------------------ */
/* Admin                                                                */
/* ------------------------------------------------------------------ */

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every plan on the platform, with filters, paging and headline numbers. */
const getAllPlansAdmin = async (query: Record<string, unknown>) => {
  const page = Math.max(Number(query.page) || 1, 1);
  const limit = Math.min(Math.max(Number(query.limit) || 12, 1), 100);
  const filter: Record<string, unknown> = {};

  if (typeof query.status === 'string' && query.status) {
    filter.status = { $in: query.status.split(',') };
  }
  if (typeof query.frequency === 'string' && query.frequency) {
    filter.frequency = query.frequency;
  }
  if (query.autoPay === 'true' || query.autoPay === 'false') {
    filter.autoPay = query.autoPay === 'true';
  }
  if (query.paymentIssue === 'true') {
    filter.lastPaymentError = { $nin: [null, ''] };
  }
  const term = typeof query.searchTerm === 'string' ? query.searchTerm.trim().slice(0, 80) : '';
  if (term) {
    const regex = new RegExp(escapeRegex(term), 'i');
    const people = await User.find({ $or: [{ name: regex }, { email: regex }] })
      .select('_id')
      .limit(200)
      .lean();
    const ids = people.map(p => p._id);
    filter.$or = [
      { title: regex },
      { location: regex },
      { customer: { $in: ids } },
      { artisan: { $in: ids } },
    ];
  }

  const [plans, total, byStatus, money, issues] = await Promise.all([
    RecurringPlan.find(filter)
      .sort({ updatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('customer', 'name email phone image')
      .populate('artisan', 'name email phone image')
      .populate('category', 'name')
      .populate('lastBooking', 'bookingNumber status paymentStatus scheduledFor occurrenceNumber')
      .lean(),
    RecurringPlan.countDocuments(filter),
    RecurringPlan.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Booking.aggregate([
      {
        $match: {
          recurringPlan: { $ne: null },
          paymentStatus: {
            $in: [BOOKING_PAYMENT_STATUSES.ESCROW_HELD, BOOKING_PAYMENT_STATUSES.PAID],
          },
        },
      },
      {
        $group: {
          _id: null,
          visits: { $sum: 1 },
          collected: { $sum: { $ifNull: ['$amountPayable', '$totalAmount'] } },
          platformFees: { $sum: { $ifNull: ['$platformServiceFeeAmount', 0] } },
          autoPaid: {
            $sum: { $cond: [{ $eq: ['$paymentSource', 'AUTO'] }, 1, 0] },
          },
        },
      },
    ]),
    RecurringPlan.countDocuments({
      status: { $in: [RECURRING_PLAN_STATUSES.ACTIVE, RECURRING_PLAN_STATUSES.PAUSED] },
      lastPaymentError: { $nin: [null, ''] },
    }),
  ]);

  const statusCounts: Record<string, number> = {};
  byStatus.forEach((row: { _id: string; count: number }) => {
    statusCounts[row._id] = row.count;
  });
  const totals = money[0] || { visits: 0, collected: 0, platformFees: 0, autoPaid: 0 };

  return {
    plans,
    pagination: { page, limit, total, totalPage: Math.ceil(total / limit) },
    summary: {
      total: Object.values(statusCounts).reduce((a, b) => a + b, 0),
      byStatus: statusCounts,
      paidVisits: totals.visits,
      autoPaidVisits: totals.autoPaid,
      collected: Number(Number(totals.collected || 0).toFixed(2)),
      platformFees: Number(Number(totals.platformFees || 0).toFixed(2)),
      paymentIssues: issues,
    },
  };
};

/** One plan with every visit, for the admin dashboard. */
const getPlanAdmin = async (planId: string) => {
  if (!Types.ObjectId.isValid(planId)) {
    throw new ApiError(StatusCodes.BAD_REQUEST, 'Invalid plan id');
  }
  const plan: any = await RecurringPlan.findById(planId)
    .populate('customer', 'name email phone image')
    .populate('artisan', 'name email phone image')
    .populate('category', 'name')
    .populate('service', 'name')
    .populate('cancelledBy', 'name role')
    .lean();
  if (!plan) throw new ApiError(StatusCodes.NOT_FOUND, 'Recurring plan not found');

  const [visits, card] = await Promise.all([
    Booking.find({ recurringPlan: plan._id })
      .select(
        'bookingNumber status paymentStatus payoutStatus paymentSource scheduledFor occurrenceNumber totalAmount amountPayable platformServiceFeeAmount artisanPayoutAmount paidAt createdAt job',
      )
      .populate('job', 'title status')
      .sort({ createdAt: -1 })
      .limit(100)
      .lean(),
    RecurringPayments.getSavedCard(String(plan.customer?._id)),
  ]);
  return { ...plan, visits, savedCard: card };
};

const cancelPlanAdmin = (planId: string, adminId: string, reason?: string) =>
  cancel(planId, adminId, reason, { byAdmin: true });

export const RecurringServices = {
  createFromBooking,
  startPlanFromJobBooking,
  afterBookingPaid,
  getMyPlans,
  getPlan,
  respond,
  pause,
  resume,
  skipNext,
  reschedule,
  cancel,
  setAutoPay,
  runDue,
  startScheduler,
  bookNextVisit,
  getAllPlansAdmin,
  getPlanAdmin,
  cancelPlanAdmin,
};
