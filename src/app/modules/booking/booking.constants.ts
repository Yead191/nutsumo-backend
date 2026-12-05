export const BOOKING_STATUSES = {
  AWAITING_PAYMENT: 'AWAITING_PAYMENT',
  CONFIRMED: 'CONFIRMED',
  IN_PROGRESS: 'IN_PROGRESS',
  DELIVERED: 'DELIVERED',
  REVISION_REQUESTED: 'REVISION_REQUESTED',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  DISPUTED: 'DISPUTED',
} as const;

export const BOOKING_PAYMENT_STATUSES = {
  UNPAID: 'UNPAID',
  ESCROW_HELD: 'ESCROW_HELD',
  PAID: 'PAID',
  REFUNDED: 'REFUNDED',
} as const;

export const BOOKING_PAYOUT_STATUSES = {
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  RELEASED: 'RELEASED',
  REJECTED: 'REJECTED',
} as const;

/**
 * Fallback rates only. The live rates are configured by admins in
 * PlatformSettings (see settings.service getFeeRates) and snapshotted onto
 * each booking when it is created, so later rate changes never alter a
 * booking that already exists.
 */
export const DEFAULT_FEE_RATES = {
  VAT: 15,
  NHIL: 2.5,
  GET_FUND_LEVY: 2.5,
  PLATFORM: 2.5,
} as const;

/** @deprecated Use DEFAULT_FEE_RATES (fallback) or SettingsServices.getFeeRates(). */
export const TAX_RATES = DEFAULT_FEE_RATES;

export const DEFAULT_PLATFORM_COMMISSION_PERCENTAGE =
  DEFAULT_FEE_RATES.VAT +
  DEFAULT_FEE_RATES.NHIL +
  DEFAULT_FEE_RATES.GET_FUND_LEVY +
  DEFAULT_FEE_RATES.PLATFORM;

export interface IFeeRates {
  vatRate: number;
  nhilRate: number;
  getFundRate: number;
  platformFeeRate: number;
}

export const DEFAULT_FEE_RATE_SET: IFeeRates = {
  vatRate: DEFAULT_FEE_RATES.VAT,
  nhilRate: DEFAULT_FEE_RATES.NHIL,
  getFundRate: DEFAULT_FEE_RATES.GET_FUND_LEVY,
  platformFeeRate: DEFAULT_FEE_RATES.PLATFORM,
};

export interface IPlatformFeeBreakdown {
  vatRate: number;
  vatAmount: number;
  nhilRate: number;
  nhilAmount: number;
  getFundLevyRate: number;
  getFundLevyAmount: number;
  /** Taxes only (VAT + NHIL + GETFund), kept apart from the platform fee. */
  statutoryLevyRate: number;
  statutoryLevyAmount: number;
  platformServiceFeeRate: number;
  platformServiceFeeAmount: number;
  /** Everything withheld: taxes + platform fee. */
  platformCommissionRate: number;
  platformFee: number;
  artisanPayoutAmount: number;
}

const money = (value: number) => Number((Number(value) || 0).toFixed(2));

/**
 * Splits a job amount into statutory levies, the Nutsumo platform fee and the
 * professional's net payout. Taxes and the platform fee are calculated
 * separately, each on the job amount.
 */
export const calculatePlatformFees = (
  amount: number,
  rates: IFeeRates = DEFAULT_FEE_RATE_SET,
): IPlatformFeeBreakdown => {
  const safeAmount = Number(amount) || 0;
  const vatAmount = money((safeAmount * rates.vatRate) / 100);
  const nhilAmount = money((safeAmount * rates.nhilRate) / 100);
  const getFundLevyAmount = money((safeAmount * rates.getFundRate) / 100);
  const statutoryLevyAmount = money(vatAmount + nhilAmount + getFundLevyAmount);
  const platformServiceFeeAmount = money(
    (safeAmount * rates.platformFeeRate) / 100,
  );
  const platformFee = money(statutoryLevyAmount + platformServiceFeeAmount);
  const statutoryLevyRate = money(
    rates.vatRate + rates.nhilRate + rates.getFundRate,
  );

  return {
    vatRate: rates.vatRate,
    vatAmount,
    nhilRate: rates.nhilRate,
    nhilAmount,
    getFundLevyRate: rates.getFundRate,
    getFundLevyAmount,
    statutoryLevyRate,
    statutoryLevyAmount,
    platformServiceFeeRate: rates.platformFeeRate,
    platformServiceFeeAmount,
    platformCommissionRate: money(statutoryLevyRate + rates.platformFeeRate),
    platformFee,
    artisanPayoutAmount: money(safeAmount - platformFee),
  };
};

export const BOOKING_SEARCHABLE_FIELDS = [
  'bookingNumber',
  'notes',
  'deliveryNotes',
  'revisionNotes',
  'disputeReason',
];
