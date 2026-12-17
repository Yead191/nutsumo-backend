export const RECURRING_FREQUENCIES = [
  'ONCE',
  'DAILY',
  'WEEKLY',
  'BIWEEKLY',
  'MONTHLY',
  'CUSTOM',
] as const;
export type RecurringFrequency = (typeof RECURRING_FREQUENCIES)[number];

export const RECURRING_PLAN_STATUSES = {
  /** Waiting for the professional to accept the arrangement. */
  PENDING_PRO: 'PENDING_PRO',
  ACTIVE: 'ACTIVE',
  PAUSED: 'PAUSED',
  CANCELLED: 'CANCELLED',
  DECLINED: 'DECLINED',
  /** Reached its end date, or a one-off "Book again" that was booked. */
  ENDED: 'ENDED',
} as const;
export type RecurringPlanStatus =
  (typeof RECURRING_PLAN_STATUSES)[keyof typeof RECURRING_PLAN_STATUSES];

/** Visits are booked (and auto-paid) this long before they are due. */
export const RECURRING_LEAD_TIME_MS = 48 * 60 * 60 * 1000;

export const FREQUENCY_LABEL: Record<RecurringFrequency, string> = {
  ONCE: 'One-time',
  DAILY: 'Daily',
  WEEKLY: 'Weekly',
  BIWEEKLY: 'Every 2 weeks',
  MONTHLY: 'Monthly',
  CUSTOM: 'Custom',
};
