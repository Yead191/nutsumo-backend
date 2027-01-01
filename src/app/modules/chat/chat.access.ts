import { Types } from 'mongoose';
import { Booking } from '../booking/booking.model';
import {
  BOOKING_PAYMENT_STATUSES,
  BOOKING_STATUSES,
} from '../booking/booking.constants';

/**
 * What a customer and a professional may do with each other, decided by the
 * bookings between them:
 *
 * - A paid booking that is still running: messages and calls.
 * - Only paid bookings that are over (completed, cancelled or refunded):
 *   messages, no calls.
 * - No paid booking yet: neither. The customer pays first, then they talk.
 *
 * Support conversations and calls from Nutsumo staff are not limited by this.
 */
export type ContactAccess = {
  canMessage: boolean;
  canCall: boolean;
  /** Why something is unavailable, in words the person can act on. */
  reason?: string;
};

/** Booking statuses that mean the work is still going on. */
const RUNNING_STATUSES = [
  BOOKING_STATUSES.CONFIRMED,
  BOOKING_STATUSES.IN_PROGRESS,
  BOOKING_STATUSES.DELIVERED,
  BOOKING_STATUSES.REVISION_REQUESTED,
  BOOKING_STATUSES.DISPUTED,
];

/** The customer's money is with Nutsumo or already released. */
const HELD_OR_PAID = [BOOKING_PAYMENT_STATUSES.ESCROW_HELD, BOOKING_PAYMENT_STATUSES.PAID];

const NOT_PAID_REASON = 'You can message and call each other once the booking is paid.';
const ENDED_REASON = 'Calls are available while a booking is in progress.';

type BookingLink = {
  customer?: Types.ObjectId | null;
  artisan?: Types.ObjectId | null;
  status?: string;
  paymentStatus?: string;
  paidAt?: Date | null;
};

const isRunning = (b: BookingLink) =>
  RUNNING_STATUSES.includes(b.status as (typeof RUNNING_STATUSES)[number]) &&
  HELD_OR_PAID.includes(b.paymentStatus as (typeof HELD_OR_PAID)[number]);

const wasPaid = (b: BookingLink) =>
  Boolean(b.paidAt) ||
  HELD_OR_PAID.includes(b.paymentStatus as (typeof HELD_OR_PAID)[number]) ||
  b.paymentStatus === BOOKING_PAYMENT_STATUSES.REFUNDED;

const fromBookings = (bookings: BookingLink[]): ContactAccess => {
  if (bookings.some(isRunning)) return { canMessage: true, canCall: true };
  if (bookings.some(wasPaid)) return { canMessage: true, canCall: false, reason: ENDED_REASON };
  return { canMessage: false, canCall: false, reason: NOT_PAID_REASON };
};

const BOOKING_FIELDS = 'customer artisan status paymentStatus paidAt';

/** Access between two users (either may be the customer). */
const between = async (a: string, b: string): Promise<ContactAccess> => {
  if (!Types.ObjectId.isValid(a) || !Types.ObjectId.isValid(b)) {
    return { canMessage: false, canCall: false, reason: NOT_PAID_REASON };
  }
  const bookings = await Booking.find({
    $or: [
      { customer: a, artisan: b },
      { customer: b, artisan: a },
    ],
  })
    .select(BOOKING_FIELDS)
    .lean<BookingLink[]>();
  return fromBookings(bookings);
};

/** Access between `userId` and each of `otherIds`, with one query. */
const forMany = async (
  userId: string,
  otherIds: string[],
): Promise<Map<string, ContactAccess>> => {
  const result = new Map<string, ContactAccess>();
  const ids = [...new Set(otherIds)].filter(id => Types.ObjectId.isValid(id));
  if (ids.length === 0) return result;

  const bookings = await Booking.find({
    $or: [
      { customer: userId, artisan: { $in: ids } },
      { artisan: userId, customer: { $in: ids } },
    ],
  })
    .select(BOOKING_FIELDS)
    .lean<BookingLink[]>();

  const byOther = new Map<string, BookingLink[]>();
  for (const b of bookings) {
    const other =
      b.customer?.toString() === userId ? b.artisan?.toString() : b.customer?.toString();
    if (!other) continue;
    byOther.set(other, [...(byOther.get(other) || []), b]);
  }
  for (const id of ids) result.set(id, fromBookings(byOther.get(id) || []));
  return result;
};

/** Support conversations: always open for messages; calls come from staff only. */
const SUPPORT_ACCESS: ContactAccess = { canMessage: true, canCall: false };

export const ContactAccessService = { between, forMany, SUPPORT_ACCESS, NOT_PAID_REASON, ENDED_REASON };
