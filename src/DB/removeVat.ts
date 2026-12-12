import { Booking } from '../app/modules/booking/booking.model';
import {
  BOOKING_PAYMENT_STATUSES,
  BOOKING_PAYOUT_STATUSES,
  BOOKING_STATUSES,
} from '../app/modules/booking/booking.constants';
import { PlatformSettings } from '../app/modules/settings/settings.model';
import { logger } from '../shared/logger';

/**
 * VAT is no longer charged on Nutsumo bookings.
 *
 * Bookings whose payout has not been released yet still carry the VAT that was
 * snapshotted when they were created. This gives that VAT back to the
 * professional (their payout goes up by the VAT amount) and drops the stored
 * VAT rate from the platform settings. Bookings already paid out are left as
 * they are: that money has moved.
 *
 * Safe to run on every start: it only touches bookings that still have VAT.
 */
export const removeVatFromOpenBookings = async () => {
  try {
    const result = await Booking.updateMany(
      {
        vatAmount: { $gt: 0 },
        payoutStatus: { $ne: BOOKING_PAYOUT_STATUSES.RELEASED },
        status: { $ne: BOOKING_STATUSES.CANCELLED },
        paymentStatus: { $ne: BOOKING_PAYMENT_STATUSES.REFUNDED },
      },
      [
        {
          $set: {
            statutoryLevyAmount: {
              $round: [{ $max: [0, { $subtract: [{ $ifNull: ['$statutoryLevyAmount', 0] }, '$vatAmount'] }] }, 2],
            },
            statutoryLevyRate: {
              $round: [{ $max: [0, { $subtract: [{ $ifNull: ['$statutoryLevyRate', 0] }, { $ifNull: ['$vatRate', 0] }] }] }, 2],
            },
            platformCommissionRate: {
              $round: [{ $max: [0, { $subtract: [{ $ifNull: ['$platformCommissionRate', 0] }, { $ifNull: ['$vatRate', 0] }] }] }, 2],
            },
            platformFee: {
              $round: [{ $max: [0, { $subtract: [{ $ifNull: ['$platformFee', 0] }, '$vatAmount'] }] }, 2],
            },
            artisanPayoutAmount: {
              $round: [{ $add: [{ $ifNull: ['$artisanPayoutAmount', 0] }, '$vatAmount'] }, 2],
            },
          },
        },
        { $set: { vatAmount: 0, vatRate: 0 } },
      ],
    );
    if (result.modifiedCount) {
      logger.info(`[VAT] Removed VAT from ${result.modifiedCount} open booking(s); payouts increased accordingly.`);
    }

    await PlatformSettings.updateOne(
      { key: 'global', 'fees.vatRate': { $exists: true } },
      { $unset: { 'fees.vatRate': '' } },
    );
  } catch (error: any) {
    logger.warn(`[VAT] Could not remove VAT from open bookings: ${error?.message || error}`);
  }
};
